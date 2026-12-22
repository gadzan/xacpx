import { describe, expect, test } from "bun:test";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type {
  TeamToolAuthorization,
  TeamToolContext,
  TeamToolName,
  TeamToolsSessionBinding,
} from "../../../src/bridge/engine/runtime/team-tools";
import { createTeamToolsHttpEndpoint } from "../../../src/kernel/team-tools-http";

const context: TeamToolContext = {
  instanceId: "local",
  leadThreadId: "th_lead",
  leadMemberId: "mb_lead",
  leadTurnId: "tu_lead",
  leadAttemptId: "at_lead",
  sessionKey: "th_lead:mb_lead",
};

function binding(overrides: Partial<TeamToolsSessionBinding> = {}): TeamToolsSessionBinding {
  return {
    bindingId: "team-tools:test",
    authorize: (): TeamToolAuthorization => ({ ok: true, context }),
    callTool: async (name, args) => ({ name, args }),
    ...overrides,
  };
}

async function rpc(
  endpoint: { url: string; headers: Array<{ name: string; value: string }> },
  body: unknown,
  options: { omitAuth?: boolean; path?: string; method?: string; timeoutMs?: number } = {},
): Promise<{ status: number; text: string; json: any }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (!options.omitAuth) {
    for (const header of endpoint.headers) headers[header.name] = header.value;
  }
  const response = await fetch(`${endpoint.url}${options.path ?? ""}`, {
    method: options.method ?? "POST",
    headers,
    body: options.method && options.method !== "POST" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: response.status, text, json };
}

describe("team tools loopback MCP endpoint", () => {
  test("requires its per-session header, loopback path, POST, and bounded body", async () => {
    const endpoint = await createTeamToolsHttpEndpoint({ binding: binding() });
    try {
      expect(endpoint.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      expect(endpoint.headers).toHaveLength(1);
      expect(endpoint.headers[0]!.value.length).toBeGreaterThanOrEqual(32);

      const noAuth = await rpc(endpoint, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { omitAuth: true });
      expect(noAuth.status).toBe(401);
      expect(noAuth.text).toBe("unauthorized");

      const wrongPath = await rpc(endpoint, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { path: "/other" });
      expect(wrongPath.status).toBe(404);

      const get = await rpc(endpoint, undefined, { method: "GET" });
      expect(get.status).toBe(405);

      const tooLarge = await rpc(endpoint, "x".repeat(300 * 1024));
      expect(tooLarge.status).toBe(413);

      const parse = await rpc(endpoint, "{not-json");
      expect(parse.status).toBe(400);
      expect(parse.json.error.code).toBe(-32700);

      const initialize = await rpc(endpoint, {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      });
      expect(initialize.status).toBe(200);
      expect(initialize.json.result).toMatchObject({
        protocolVersion: "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "xacpx-team", version: "1.0.0" },
      });

      const initialized = await rpc(endpoint, { jsonrpc: "2.0", method: "notifications/initialized" });
      expect(initialized.status).toBe(202);

      const ping = await rpc(endpoint, { jsonrpc: "2.0", id: 2, method: "ping" });
      expect(ping.json.result).toEqual({});

      const unknownMethod = await rpc(endpoint, { jsonrpc: "2.0", id: 3, method: "resources/list" });
      expect(unknownMethod.json.error.code).toBe(-32601);

      const tools = await rpc(endpoint, { jsonrpc: "2.0", id: 4, method: "tools/list" });
      expect(tools.json.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
        "list_members", "create_worker", "attach_partner", "send_to_member", "read_member",
      ]);
      for (const tool of tools.json.result.tools) {
        expect(tool.description.length).toBeGreaterThan(10);
        expect(tool.inputSchema.type).toBe("object");
        expect(tool.inputSchema.additionalProperties).toBe(false);
      }

      const unknownTool = await rpc(endpoint, {
        jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "run_shell", arguments: {} },
      });
      expect(unknownTool.json.error.code).toBe(-32602);
    } finally {
      await endpoint.close();
    }
  });

  test("validates tool arguments, re-authorizes every call, and returns tool errors without leaking internals", async () => {
    let authorized = true;
    const calls: Array<{ name: TeamToolName; args: unknown; context: TeamToolContext }> = [];
    const endpoint = await createTeamToolsHttpEndpoint({
      binding: binding({
        authorize: () => authorized ? { ok: true, context } : { ok: false, reason: "team tools are only available to the active local unrestricted Lead" },
        callTool: async (name, args, toolContext) => {
          calls.push({ name, args, context: toolContext });
          if (name === "create_worker") throw new RpcError("team-agent-unavailable", "agent is not available: nope");
          return { ok: true, name, args };
        },
      }),
    });
    try {
      const invalid = await rpc(endpoint, {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_to_member", arguments: { memberThreadId: "t2", text: "   " } },
      });
      expect(invalid.json.result.isError).toBe(true);
      expect(invalid.json.result.content[0].text).toBe("team-tool-invalid: text must be a non-empty string");
      expect(calls).toHaveLength(0);

      const unexpected = await rpc(endpoint, {
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_members", arguments: { extra: true } },
      });
      expect(unexpected.json.result.isError).toBe(true);
      expect(calls).toHaveLength(0);

      const ok = await rpc(endpoint, {
        jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "send_to_member", arguments: { memberThreadId: "t2", text: "do it" } },
      });
      expect(ok.json.result.isError).toBeUndefined();
      expect(ok.json.result.content[0].type).toBe("text");
      expect(JSON.parse(ok.json.result.content[0].text)).toEqual({ ok: true, name: "send_to_member", args: { memberThreadId: "t2", text: "do it" } });
      expect(calls[0]!.context).toEqual(context);

      const toolError = await rpc(endpoint, {
        jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "create_worker", arguments: { label: "W" } },
      });
      expect(toolError.json.result.isError).toBe(true);
      expect(toolError.json.result.content[0].text).toBe("team-agent-unavailable: agent is not available: nope");

      authorized = false;
      const denied = await rpc(endpoint, {
        jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_members", arguments: {} },
      });
      expect(denied.json.error.code).toBe(-32001);
      expect(denied.json.error.message).toContain("active local unrestricted Lead");
    } finally {
      await endpoint.close();
    }
  });

  test("accepts role fields on create_worker and attach_partner and rejects invalid values", async () => {
    const calls: Array<{ name: TeamToolName; args: unknown }> = [];
    const endpoint = await createTeamToolsHttpEndpoint({
      binding: binding({
        callTool: async (name, args) => {
          calls.push({ name, args });
          return { ok: true, name, args };
        },
      }),
    });
    try {
      const tools = await rpc(endpoint, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      const createWorker = tools.json.result.tools.find((tool: { name: string }) => tool.name === "create_worker");
      const attachPartner = tools.json.result.tools.find((tool: { name: string }) => tool.name === "attach_partner");
      for (const property of ["roleTemplateId", "roleName", "rolePrompt", "readOnly"]) {
        expect(createWorker.inputSchema.properties[property]).toBeDefined();
        expect(attachPartner.inputSchema.properties[property]).toBeDefined();
      }

      const roleArgs = {
        roleTemplateId: "reviewer",
        roleName: "Custom reviewer",
        rolePrompt: "Review the patch and cite evidence.",
        readOnly: true,
      };
      const created = await rpc(endpoint, {
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "create_worker", arguments: { label: "Reviewer", ...roleArgs } },
      });
      expect(created.json.result.isError).toBeUndefined();
      expect(JSON.parse(created.json.result.content[0].text)).toEqual({
        ok: true, name: "create_worker", args: { label: "Reviewer", ...roleArgs },
      });
      const attached = await rpc(endpoint, {
        jsonrpc: "2.0", id: 3, method: "tools/call",
        params: { name: "attach_partner", arguments: { memberThreadId: "t2", ...roleArgs } },
      });
      expect(attached.json.result.isError).toBeUndefined();
      expect(JSON.parse(attached.json.result.content[0].text)).toEqual({
        ok: true, name: "attach_partner", args: { memberThreadId: "t2", ...roleArgs },
      });
      expect(calls).toHaveLength(2);

      const invalidCases: Array<{ name: TeamToolName; arguments: Record<string, unknown> }> = [
        { name: "create_worker", arguments: { roleName: 42 } },
        { name: "create_worker", arguments: { roleName: "x".repeat(101) } },
        { name: "create_worker", arguments: { roleTemplateId: "   " } },
        { name: "create_worker", arguments: { rolePrompt: "x".repeat(8_001) } },
        { name: "create_worker", arguments: { readOnly: "yes" } },
        { name: "create_worker", arguments: { roleLevel: "senior" } },
        { name: "attach_partner", arguments: { memberThreadId: "t2", rolePrompt: 7 } },
        { name: "attach_partner", arguments: { memberThreadId: "t2", readOnly: 1 } },
        { name: "attach_partner", arguments: { memberThreadId: "t2", unknownRole: true } },
      ];
      for (const [index, invalid] of invalidCases.entries()) {
        const response = await rpc(endpoint, {
          jsonrpc: "2.0", id: 10 + index, method: "tools/call",
          params: { name: invalid.name, arguments: invalid.arguments },
        });
        expect(response.json.result.isError).toBe(true);
        expect(response.json.result.content[0].text).toStartWith("team-tool-invalid:");
      }
      expect(calls).toHaveLength(2);
    } finally {
      await endpoint.close();
    }
  });

  test("serves JSON-RPC batches and closes its listener", async () => {
    const endpoint = await createTeamToolsHttpEndpoint({ binding: binding() });
    const batch = await rpc(endpoint, [
      { jsonrpc: "2.0", id: "a", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "b", method: "tools/list" },
    ]);
    expect(batch.status).toBe(200);
    expect(batch.json.map((entry: { id: string }) => entry.id)).toEqual(["a", "b"]);
    await endpoint.close();
    await expect(fetch(endpoint.url, { method: "POST" })).rejects.toBeDefined();
  });
});
