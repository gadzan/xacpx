import { expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import {
  createXacpxRuntimeAdapter,
  type XacpxRuntimeAdapter,
} from "../../../../../src/bridge/engine/runtime/runtime-adapter";
import type { XacpxRuntimeSessionHandle } from "../../../../../src/bridge/engine/runtime/runtime-contract";
import { AcpSessionStore } from "../../../../../src/acp/acp-session-store";
import {
  TEAM_PLAN_MCP_DENIED_CODE,
  TEAM_PLAN_MCP_INVALID_PARAMS_CODE,
  TEAM_PLAN_TOOL_NAME,
  type TeamPlanAuthorization,
  type TeamPlanCaller,
  type TeamPlanHost,
  type TeamPlanReceiptInput,
  type TeamPlanSessionBinding,
  type TeamPlanTurnContext,
} from "../../../../../src/bridge/engine/runtime/team-plan";
import { rmTemp } from "../../../../helpers/rm-temp";

const MOCK_AGENT = resolve(import.meta.dir, "../../../../fixtures/mock-acp-team-agent.mjs");

function validPlan() {
  return {
    roles: [
      { id: "lead", title: "Lead", responsibility: "plan, integrate and review" },
      { id: "dev", title: "Developer", responsibility: "implement the slice" },
    ],
    assignments: [
      { id: "t1", title: "Implement slice", roleId: "dev", dependsOn: [] },
      { id: "t2", title: "Review slice", roleId: "lead", dependsOn: ["t1"] },
    ],
  };
}

interface HostState {
  active: boolean;
  reason: string;
  currentInstanceId: string;
  caller: TeamPlanCaller;
  turn: TeamPlanTurnContext;
  authorizeCalls: number;
}

interface HostFixture {
  host: TeamPlanHost;
  binding: TeamPlanSessionBinding;
  bindingId: string;
  received: TeamPlanReceiptInput[];
  state: HostState;
  resolveCalls: number;
}

function defaultAuthorization(state: HostState): TeamPlanAuthorization {
  if (!state.active) return { ok: false, reason: state.reason };
  if (state.currentInstanceId !== state.caller.instanceId) {
    return { ok: false, reason: "cross-instance" };
  }
  return { ok: true, caller: { ...state.caller }, turn: { ...state.turn } };
}

function makeHost(
  sessionKey: string,
  options?: {
    bindingId?: string;
    resolve?: boolean;
    authorize?: (state: HostState, call: number) => TeamPlanAuthorization | Promise<TeamPlanAuthorization>;
  },
): HostFixture {
  const bindingId = options?.bindingId ?? "lead-binding-1";
  const received: TeamPlanReceiptInput[] = [];
  const state: HostState = {
    active: true,
    reason: "expired",
    currentInstanceId: "local-instance",
    caller: {
      instanceId: "local-instance",
      threadId: "thread-1",
      memberId: "member-lead",
      sessionId: sessionKey,
      role: "lead",
    },
    turn: { turnId: "turn-1", attemptId: "attempt-1" },
    authorizeCalls: 0,
  };
  let resolveCalls = 0;
  const binding: TeamPlanSessionBinding = {
    bindingId,
    attemptContext: () => "[Team plan delivery context]\nTurn marker: fixture-marker-1\nEcho this marker.\n[End team plan delivery context]",
    authorize: () => {
      state.authorizeCalls += 1;
      if (options?.authorize) return options.authorize(state, state.authorizeCalls);
      return defaultAuthorization(state);
    },
    receive: (input) => {
      received.push(input);
      return { accepted: true, planId: `plan-${received.length}` };
    },
  };
  const host: TeamPlanHost = {
    resolveSessionBinding: () => {
      resolveCalls += 1;
      return options?.resolve === false ? undefined : binding;
    },
  };
  return {
    host,
    binding,
    bindingId,
    received,
    state,
    get resolveCalls() { return resolveCalls; },
  };
}

type TraceEvent = Record<string, unknown> & { event: string; pid: number };

async function readTrace(traceFile: string): Promise<TraceEvent[]> {
  const text = await readFile(traceFile, "utf8");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as TraceEvent);
}

async function runPrompt(
  adapter: XacpxRuntimeAdapter,
  handle: XacpxRuntimeSessionHandle,
  text: string,
): Promise<{ text: string; status: string }> {
  const turn = adapter.startTurn({ handle, text });
  await turn.promptStarted;
  let reply = "";
  for await (const event of turn.events) {
    if (event.type === "text_delta") reply += event.text;
  }
  const result = await turn.result;
  return { text: reply, status: result.status };
}

async function directCall(
  adapter: XacpxRuntimeAdapter,
  handle: XacpxRuntimeSessionHandle,
  payload: Record<string, unknown>,
  marker: string | null = "fixture-marker-1",
): Promise<{ status: number; body: any }> {
  const args = payload.arguments;
  const withMarker = marker === null || typeof args !== "object" || args === null || Array.isArray(args) || Object.hasOwn(args, "turnMarker")
    ? payload
    : { ...payload, arguments: { ...(args as Record<string, unknown>), turnMarker: marker } };
  const turn = await runPrompt(adapter, handle, `team-plan-direct:${JSON.stringify(withMarker)}`);
  expect(turn.status).toBe("completed");
  const parsed = JSON.parse(turn.text);
  return parsed;
}

test("Lead session gets team.submit_plan over standard HTTP MCP and reuses it across two turns with per-turn attribution", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-two-turns-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const fixture = makeHost("lead-session-1");
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "lead-session-1", agent: "mock", cwd: stateDir });
    const plan = validPlan();

    fixture.state.turn = { turnId: "turn-1", attemptId: "attempt-1" };
    const first = await runPrompt(adapter, handle, `team-plan:${JSON.stringify(plan)}`);
    expect(first.status).toBe("completed");
    const firstFlow = JSON.parse(first.text);
    expect(firstFlow.ok).toBe(true);
    expect(firstFlow.list.tools).toHaveLength(1);
    expect(firstFlow.list.tools[0].name).toBe(TEAM_PLAN_TOOL_NAME);
    expect(firstFlow.call.isError).toBe(false);
    expect(firstFlow.call.content[0].text).toContain("plan-1");
    expect(fixture.received).toHaveLength(1);
    expect(fixture.received[0].turn).toEqual({ turnId: "turn-1", attemptId: "attempt-1" });
    expect(fixture.received[0].caller).toEqual(fixture.state.caller);
    expect(fixture.received[0].bindingId).toBe("lead-binding-1");
    expect(fixture.received[0].turnMarker).toBe("fixture-marker-1");
    expect(fixture.received[0].plan).toEqual(plan);

    // Second round on the same warm handle: same URL/secret and no restart;
    // the host attributes it to a different turn/attempt.
    fixture.state.turn = { turnId: "turn-2", attemptId: "attempt-2" };
    const second = await runPrompt(adapter, handle, `team-plan:${JSON.stringify(plan)}`);
    const secondFlow = JSON.parse(second.text);
    expect(secondFlow.ok).toBe(true);
    expect(secondFlow.url).toBe(firstFlow.url);
    expect(secondFlow.call.isError).toBe(false);
    expect(secondFlow.call.content[0].text).toContain("plan-2");
    expect(fixture.received).toHaveLength(2);
    expect(fixture.received[1].turn).toEqual({ turnId: "turn-2", attemptId: "attempt-2" });
    expect(fixture.received[1].caller).toEqual(fixture.state.caller);
    expect(fixture.resolveCalls).toBe(1);

    const events = await readTrace(traceFile);
    expect(events.filter((event) => event.event === "initialize")).toHaveLength(1);
    expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
    const created = events.find((event) => event.event === "session/new")!;
    const servers = created.mcpServers as Array<Record<string, unknown>>;
    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({ type: "http", name: "team", url: firstFlow.url });
    expect(servers[0].headerNames).toEqual(["X-Xacpx-Team-Plan"]);
    expect(events.filter((event) => event.event === "prompt")).toHaveLength(2);
    expect(new Set(events.map((event) => event.pid)).size).toBe(1);
    const traceText = await readFile(traceFile, "utf8");
    expect(traceText).not.toContain("headers");

    const record = await new AcpSessionStore(stateDir).load("lead-session-1");
    expect(record).toBeDefined();
    expect(JSON.stringify(record)).not.toContain("X-Xacpx-Team-Plan");
    expect(JSON.stringify(record)).not.toContain("headers");
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("the restricted team server is injected on session/resume and session/load", async () => {
  for (const mode of ["resume", "load"] as const) {
    const stateDir = await mkdtemp(join(tmpdir(), `xacpx-team-plan-${mode}-`));
    const traceFile = join(stateDir, "trace.ndjson");
    const agent = [process.execPath, MOCK_AGENT, ...(mode === "load" ? ["--load-only"] : []), traceFile];
    let adapter: XacpxRuntimeAdapter | undefined;
    let handle: XacpxRuntimeSessionHandle | undefined;
    try {
      const fixture1 = makeHost("lead-session-reopen", { bindingId: `lead-binding-${mode}` });
      adapter = createXacpxRuntimeAdapter({
        stateDir,
        permissionMode: "approve-all",
        nonInteractivePermissions: "deny",
        agentOverrides: { mock: agent },
        teamPlanHost: fixture1.host,
      });
      handle = await adapter.ensure({ sessionKey: "lead-session-reopen", agent: "mock", cwd: stateDir });
      const created = await readTrace(traceFile);
      const initialServers = created.find((event) => event.event === "session/new")?.mcpServers as Array<Record<string, unknown>>;
      expect(initialServers).toHaveLength(1);
      expect(initialServers[0]).toMatchObject({ type: "http", name: "team" });
      expect(typeof initialServers[0].url).toBe("string");
      expect(initialServers[0].headerNames).toEqual(["X-Xacpx-Team-Plan"]);
      await adapter.close(handle);
      adapter = undefined;
      handle = undefined;

      const fixture2 = makeHost("lead-session-reopen", { bindingId: `lead-binding-${mode}` });
      adapter = createXacpxRuntimeAdapter({
        stateDir,
        permissionMode: "approve-all",
        nonInteractivePermissions: "deny",
        agentOverrides: { mock: agent },
        teamPlanHost: fixture2.host,
      });
      handle = await adapter.ensure({ sessionKey: "lead-session-reopen", agent: "mock", cwd: stateDir });
      const events = await readTrace(traceFile);
      const attach = events.find((event) => event.event === `session/${mode}`);
      expect(attach).toBeDefined();
      const attachedServers = attach?.mcpServers as Array<Record<string, unknown>>;
      expect(attachedServers).toHaveLength(1);
      expect(attachedServers[0]).toMatchObject({ type: "http", name: "team" });
      expect(typeof attachedServers[0].url).toBe("string");
      expect(attachedServers[0].headerNames).toEqual(["X-Xacpx-Team-Plan"]);
      expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);

      const prompt = await runPrompt(adapter, handle, `team-plan:${JSON.stringify(validPlan())}`);
      const flow = JSON.parse(prompt.text);
      expect(flow.ok).toBe(true);
      expect(flow.call.isError).toBe(false);
      expect(fixture2.received).toHaveLength(1);
      expect(fixture2.received[0].bindingId).toBe(`lead-binding-${mode}`);
    } finally {
      if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
      await rmTemp(stateDir);
    }
  }
}, 60_000);

test("default off: ordinary sessions receive no extra tool and no MCP server", async () => {
  for (const caseName of ["no-host", "host-returns-no-lead"] as const) {
    const stateDir = await mkdtemp(join(tmpdir(), `xacpx-team-plan-${caseName}-`));
    const traceFile = join(stateDir, "trace.ndjson");
    const fixture = makeHost("ordinary-session", { resolve: false });
    let adapter: XacpxRuntimeAdapter | undefined;
    let handle: XacpxRuntimeSessionHandle | undefined;
    try {
      adapter = createXacpxRuntimeAdapter({
        stateDir,
        permissionMode: "approve-all",
        nonInteractivePermissions: "deny",
        agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
        ...(caseName === "host-returns-no-lead" ? { teamPlanHost: fixture.host } : {}),
      });
      handle = await adapter.ensure({ sessionKey: "ordinary-session", agent: "mock", cwd: stateDir });
      const events = await readTrace(traceFile);
      expect(events.find((event) => event.event === "session/new")?.mcpServers).toEqual([]);
      const prompt = await runPrompt(adapter, handle, `team-plan:${JSON.stringify(validPlan())}`);
      const flow = JSON.parse(prompt.text);
      expect(flow).toMatchObject({ ok: false, error: "NO_TEAM_SERVER" });
      expect(fixture.received).toHaveLength(0);
      expect(fixture.resolveCalls).toBe(caseName === "host-returns-no-lead" ? 1 : 0);
    } finally {
      if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
      await rmTemp(stateDir);
    }
  }
}, 40_000);

test("restricted permission mode does not inject the team tool", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-restricted-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const fixture = makeHost("restricted-session", { bindingId: "restricted-binding" });
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-reads",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "restricted-session", agent: "mock", cwd: stateDir });
    const events = await readTrace(traceFile);
    expect(events.find((event) => event.event === "session/new")?.mcpServers).toEqual([]);
    const prompt = await runPrompt(adapter, handle, `team-plan:${JSON.stringify(validPlan())}`);
    expect(JSON.parse(prompt.text)).toMatchObject({ ok: false, error: "NO_TEAM_SERVER" });
    expect(fixture.received).toHaveLength(0);
    expect(fixture.resolveCalls).toBe(0);
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("unknown agent capability (no HTTP MCP advertisement) keeps the tool off", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-unknown-cap-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const fixture = makeHost("lead-unknown-cap", { bindingId: "lead-binding-1" });
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, "--no-http-mcp", traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "lead-unknown-cap", agent: "mock", cwd: stateDir });
    const events = await readTrace(traceFile);
    expect(events.find((event) => event.event === "initialize")?.mcpHttp).toBe(false);
    expect(events.find((event) => event.event === "session/new")?.mcpServers).toEqual([]);
    const prompt = await runPrompt(adapter, handle, `team-plan:${JSON.stringify(validPlan())}`);
    expect(JSON.parse(prompt.text)).toMatchObject({ ok: false, error: "NO_TEAM_SERVER" });
    expect(fixture.received).toHaveLength(0);
    expect(fixture.resolveCalls).toBe(0);
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("host execution-context check denies expired, non-Lead, cross-instance and invalid-turn calls", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-denials-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const fixture = makeHost("lead-session-denials", { bindingId: "lead-binding-1" });
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "lead-session-denials", agent: "mock", cwd: stateDir });

    fixture.state.turn = { turnId: "turn-deny", attemptId: "attempt-deny" };
    const accepted = await directCall(adapter, handle, { arguments: validPlan() });
    expect(accepted.status).toBe(200);
    expect(accepted.body.result).toMatchObject({ isError: false });
    expect(fixture.received).toHaveLength(1);
    expect(fixture.received[0].turn).toEqual({ turnId: "turn-deny", attemptId: "attempt-deny" });

    fixture.state.active = false;
    fixture.state.reason = "expired";
    const expired = await directCall(adapter, handle, { arguments: validPlan() });
    expect(expired.body.error).toMatchObject({ code: TEAM_PLAN_MCP_DENIED_CODE });
    expect(expired.body.error.message).toContain("expired");
    expect(fixture.received).toHaveLength(1);

    fixture.state.active = true;
    fixture.state.caller = { ...fixture.state.caller, role: "member" } as unknown as TeamPlanCaller;
    const nonLead = await directCall(adapter, handle, { arguments: validPlan() });
    expect(nonLead.body.error).toMatchObject({ code: TEAM_PLAN_MCP_DENIED_CODE });
    expect(nonLead.body.error.message).toContain("not the Lead");
    expect(fixture.received).toHaveLength(1);

    fixture.state.caller = { ...fixture.state.caller, role: "lead" } as TeamPlanCaller;
    fixture.state.currentInstanceId = "other-instance";
    const crossInstance = await directCall(adapter, handle, { arguments: validPlan() });
    expect(crossInstance.body.error).toMatchObject({ code: TEAM_PLAN_MCP_DENIED_CODE });
    expect(crossInstance.body.error.message).toContain("cross-instance");
    expect(fixture.received).toHaveLength(1);

    fixture.state.currentInstanceId = "local-instance";
    fixture.state.caller = { ...fixture.state.caller, sessionId: "other-session" };
    const wrongBinding = await directCall(adapter, handle, { arguments: validPlan() });
    expect(wrongBinding.body.error).toMatchObject({ code: TEAM_PLAN_MCP_DENIED_CODE });
    expect(wrongBinding.body.error.message).toContain("does not match this session binding");
    expect(fixture.received).toHaveLength(1);

    fixture.state.caller = { ...fixture.state.caller, sessionId: "lead-session-denials" };
    fixture.state.turn = { turnId: "", attemptId: "attempt-deny" };
    const noTurn = await directCall(adapter, handle, { arguments: validPlan() });
    expect(noTurn.body.error).toMatchObject({ code: TEAM_PLAN_MCP_DENIED_CODE });
    expect(noTurn.body.error.message).toContain("invalid host turn context");
    expect(fixture.received).toHaveLength(1);

    expect(fixture.state.authorizeCalls).toBeGreaterThan(0);
    const events = await readTrace(traceFile);
    expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
    expect(events.filter((event) => event.event === "initialize")).toHaveLength(1);
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("tool parameters stay data-only: spoofed caller/turn, unknown fields and invalid dependencies are rejected", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-params-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const fixture = makeHost("lead-session-params", { bindingId: "lead-binding-1" });
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "lead-session-params", agent: "mock", cwd: stateDir });

    const spoofed = {
      ...validPlan(),
      caller: {
        instanceId: "spoofed-instance",
        threadId: "spoofed-thread",
        memberId: "spoofed-member",
        sessionId: "spoofed-session",
        role: "lead",
      },
      turn: { turnId: "spoofed-turn", attemptId: "spoofed-attempt" },
    };
    const spoof = await directCall(adapter, handle, { arguments: spoofed });
    expect(spoof.body.error).toMatchObject({ code: TEAM_PLAN_MCP_INVALID_PARAMS_CODE });
    expect(spoof.body.error.message).toContain("unknown field");
    expect(fixture.received).toHaveLength(0);

    const unknownRoleField = {
      ...validPlan(),
      roles: [{ ...validPlan().roles[0], command: "rm -rf /" }, validPlan().roles[1]],
    };
    const unknown = await directCall(adapter, handle, { arguments: unknownRoleField });
    expect(unknown.body.error).toMatchObject({ code: TEAM_PLAN_MCP_INVALID_PARAMS_CODE });
    expect(unknown.body.error.message).toContain("unknown field: command");
    expect(fixture.received).toHaveLength(0);

    const cycle = {
      roles: validPlan().roles,
      assignments: [
        { id: "t1", title: "A", roleId: "dev", dependsOn: ["t2"] },
        { id: "t2", title: "B", roleId: "dev", dependsOn: ["t1"] },
      ],
    };
    const cyclic = await directCall(adapter, handle, { arguments: cycle });
    expect(cyclic.body.error).toMatchObject({ code: TEAM_PLAN_MCP_INVALID_PARAMS_CODE });
    expect(cyclic.body.error.message).toContain("cycle");
    expect(fixture.received).toHaveLength(0);

    const missingDep = {
      roles: validPlan().roles,
      assignments: [{ id: "t1", title: "A", roleId: "dev", dependsOn: ["missing"] }],
    };
    const dangling = await directCall(adapter, handle, { arguments: missingDep });
    expect(dangling.body.error).toMatchObject({ code: TEAM_PLAN_MCP_INVALID_PARAMS_CODE });
    expect(dangling.body.error.message).toContain("unknown task");
    expect(fixture.received).toHaveLength(0);

    const missingMarker = await directCall(adapter, handle, { arguments: validPlan() }, null);
    expect(missingMarker.body.error).toMatchObject({ code: TEAM_PLAN_MCP_INVALID_PARAMS_CODE });
    expect(missingMarker.body.error.message).toContain("turnMarker");
    expect(fixture.received).toHaveLength(0);

    fixture.state.turn = { turnId: "turn-params", attemptId: "attempt-params" };
    const ok = await directCall(adapter, handle, { arguments: validPlan() });
    expect(ok.body.result).toMatchObject({ isError: false });
    expect(fixture.received).toHaveLength(1);
    expect(fixture.received[0].turn).toEqual({ turnId: "turn-params", attemptId: "attempt-params" });
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("HTTP carrier requires the per-session auth header and exposes no generic control surface", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-http-auth-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const fixture = makeHost("lead-session-auth", { bindingId: "lead-binding-1" });
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "lead-session-auth", agent: "mock", cwd: stateDir });
    const events = await readTrace(traceFile);
    const created = events.find((event) => event.event === "session/new")!;
    const servers = created.mcpServers as Array<{ url: string }>;
    const url = servers[0]!.url;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "team.submit_plan", arguments: validPlan() },
    });
    const noAuth = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(noAuth.status).toBe(401);
    await noAuth.text();

    const wrongAuth = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-xacpx-team-plan": "wrong-secret" },
      body,
    });
    expect(wrongAuth.status).toBe(401);
    await wrongAuth.text();

    const getMethod = await fetch(url, { method: "GET" });
    expect(getMethod.status).toBe(401);
    await getMethod.text();

    expect(fixture.received).toHaveLength(0);
    const rawTrace = await readFile(traceFile, "utf8");
    expect(rawTrace).not.toContain("wrong-secret");
    expect(rawTrace).not.toContain("headers");
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("a plan call whose authorization finishes after the session ended does not reach receive", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-team-plan-race-"));
  const traceFile = join(stateDir, "trace.ndjson");
  const authGate = Promise.withResolvers<TeamPlanAuthorization>();
  const authHit = Promise.withResolvers<void>();
  const fixture = makeHost("lead-session-race", {
    bindingId: "lead-binding-1",
    authorize: (state, call) => {
      if (call === 1) {
        authHit.resolve();
        return authGate.promise;
      }
      return defaultAuthorization(state);
    },
  });
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  let closePromise: Promise<void> | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, traceFile] },
      teamPlanHost: fixture.host,
    });
    handle = await adapter.ensure({ sessionKey: "lead-session-race", agent: "mock", cwd: stateDir });
    const turn = adapter.startTurn({
      handle,
      text: `team-plan-direct:${JSON.stringify({ arguments: { ...validPlan(), turnMarker: "fixture-marker-1" } })}`,
    });
    await turn.promptStarted;
    await authHit.promise;
    // End the session while host authorization is still pending, then let the
    // late authorization resolve successfully.
    closePromise = adapter.close(handle, { discardPersistentState: true });
    handle = undefined;
    const state = fixture.state;
    authGate.resolve({
      ok: true,
      caller: { ...state.caller },
      turn: { turnId: "late-turn", attemptId: "late-attempt" },
    });
    await closePromise.catch(() => {});
    await turn.result.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fixture.received).toHaveLength(0);
  } finally {
    if (closePromise) await closePromise.catch(() => {});
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);
