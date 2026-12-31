import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { ClaudeModPaneBridge, type ClaudeModChildProcess } from "../../../../src/experimental/claude-mod-pane/bridge";
import {
  CLAUDE_MOD_PANE_EXPERIMENT_ENV,
  ClaudeModExperimentDisabledError,
  isClaudeModPaneExperimentEnabled,
} from "../../../../src/experimental/claude-mod-pane/protocol";

class FakeClaudeProcess extends EventEmitter implements ClaudeModChildProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly frames: Array<Record<string, unknown>> = [];
  private readonly responses: Array<Record<string, unknown>> = [];
  private buffer = "";
  private count = 0;
  private inputs: Array<Record<string, unknown>> = [];
  silent = false;

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.flushLines();
    });
  }

  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  on(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }

  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.once(event, listener);
  }

  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  off(event: "error", listener: (error: Error) => void): this;
  off(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.off(event, listener);
  }

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    return true;
  }

  requestsOf(subtype: string): Array<Record<string, unknown>> {
    return this.frames
      .map((frame) => frame.request)
      .filter((request): request is Record<string, unknown> => typeof request === "object" && request !== null && (request as Record<string, unknown>).subtype === subtype);
  }

  private flushLines(): void {
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      const frame = JSON.parse(line) as Record<string, unknown>;
      this.frames.push(frame);
      if (this.silent) continue;
      this.handleFrame(frame);
    }
  }

  private handleFrame(frame: Record<string, unknown>): void {
    if (frame.type !== "control_request") return;
    const requestId = String(frame.request_id ?? "");
    const request = frame.request as Record<string, unknown>;
    const subtype = String(request.subtype ?? "");
    if (subtype === "initialize") {
      this.respond(requestId, { claude_code_version: "2.1.358-fake", capabilities: ["ui_surface_v1"] });
      return;
    }
    if (subtype === "ui_attach") {
      this.respond(requestId, { surfaces: [request.surface] });
      this.push({
        type: "system",
        subtype: "ui_panes",
        panes: [{ id: "pane-probe", title: "Pane Probe", plugin: "test-plugin", rows: 12 }],
        shown_id: "pane-probe",
        focused_id: null,
        focus_requested_id: null,
      });
      this.push({ type: "system", subtype: "ui_log", plugin: "test-plugin", text: "fixture attached" });
      return;
    }
    if (subtype === "ui_render") {
      const component = String(request.component ?? "");
      if (component === "AbovePrompt") {
        const handle = 100;
        this.respond(requestId, {
          tree: {
            type: "Box",
            props: { flexDirection: "row", gap: 1 },
            children: [
              { type: "Text", children: [`AbovePrompt count=${this.count}`] },
              { type: "Button", props: { key: "above-inc", label: "+1" }, press: { plugin: "test-plugin", handle } },
            ],
          },
          props: {},
          rewritten: false,
          hooked: true,
          drawn_by: ["test-plugin"],
        });
        return;
      }
      if (component === "Pane") {
        this.respond(requestId, {
          tree: {
            type: "Box",
            props: { flexDirection: "column", gap: 1, padding: 1 },
            children: [
              { type: "Text", children: [`Count: ${this.count}`] },
              { type: "Button", props: { key: "pane-inc", label: "Increment", variant: "primary" }, press: { plugin: "test-plugin", handle: 101 } },
              { type: "Input", props: { key: "note", label: "Note", value: String(this.inputs.at(-1)?.value ?? "") }, press: { plugin: "test-plugin", handle: 201 } },
              { type: "Select", props: { key: "mode", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }], value: "a" }, press: { plugin: "test-plugin", handle: 202 } },
            ],
          },
          props: {},
          rewritten: false,
          hooked: true,
          drawn_by: ["test-plugin"],
        });
        return;
      }
      this.error(requestId, `unsupported component ${component}`);
      return;
    }
    if (subtype === "ui_press") {
      const handle = Number(request.handle);
      if (handle !== 100 && handle !== 101) {
        this.respond(requestId, { handled: false });
        return;
      }
      this.count += 1;
      this.push({ type: "system", subtype: "ui_invalidate", event: "ui.render" });
      this.respond(requestId, { handled: true, element: String(request.key ?? "") });
      return;
    }
    if (subtype === "ui_input") {
      this.inputs.push({ type: "input", kind: request.kind, value: request.value, key: request.key, instance_id: request.instance_id });
      this.respond(requestId, { handled: true, element: String(request.key ?? ""), value: String(request.value ?? "") });
      return;
    }
    if (subtype === "ui_select") {
      this.inputs.push({ type: "select", value: request.value, key: request.key, instance_id: request.instance_id });
      this.respond(requestId, { handled: true, element: String(request.key ?? ""), value: String(request.value ?? "") });
      return;
    }
    if (subtype === "ui_detach") {
      this.respond(requestId, { detached: true, surfaces: [] });
      return;
    }
    this.error(requestId, `unsupported subtype ${subtype}`);
  }

  private respond(requestId: string, response: unknown): void {
    this.push({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response },
    });
  }

  private error(requestId: string, error: string): void {
    this.push({
      type: "control_response",
      response: { subtype: "error", request_id: requestId, error, error_code: "test_error" },
    });
  }

  private push(frame: Record<string, unknown>): void {
    this.responses.push(frame);
    this.stdout.write(`${JSON.stringify(frame)}\n`);
  }
}

describe("Claude Mod Pane experiment switch", () => {
  test("requires XACPX_EXPERIMENT_CLAUDE_MOD_PANE=1 or explicit enabled", () => {
    expect(isClaudeModPaneExperimentEnabled({})).toBe(false);
    expect(isClaudeModPaneExperimentEnabled({ [CLAUDE_MOD_PANE_EXPERIMENT_ENV]: "1" })).toBe(true);
    expect(() => new ClaudeModPaneBridge({ enabled: false, claudeBinary: "/bin/false" })).toThrow(ClaudeModExperimentDisabledError);
  });

  test("ships a minimal fixture plugin with AbovePrompt and Pane hooks", () => {
    const root = resolve(import.meta.dir, "../../../../src/experimental/claude-mod-pane/fixture");
    const manifest = JSON.parse(readFileSync(resolve(root, ".claude-plugin/plugin.json"), "utf8")) as { name: string };
    const hooks = JSON.parse(readFileSync(resolve(root, "hooks/hooks.json"), "utf8")) as { modules: string[] };
    const source = readFileSync(resolve(root, "hooks/register.js"), "utf8");
    expect(manifest.name).toBe("pane-mods-fixture");
    expect(hooks.modules).toEqual(["./register.js"]);
    expect(source).toContain("component: 'AbovePrompt'");
    expect(source).toContain("component: 'Pane'");
    expect(source).toContain("Button");
    expect(source).toContain("Count: ${count}");
  });
});

describe("ClaudeModPaneBridge control protocol", () => {
  test("attaches, renders AbovePrompt and Pane, and applies press/input/select actions", async () => {
    const fake = new FakeClaudeProcess();
    fake.stderr.write("fixture stderr line\n");
    const bridge = new ClaudeModPaneBridge({
      enabled: true,
      claudeBinary: "/fake/claude",
      spawn: () => fake,
      requestTimeoutMs: 500,
      paneWaitMs: 500,
    });

    const started = await bridge.start();
    expect(started.connected).toBe(true);
    expect(started.surface).toBe("desktop");
    expect(started.panes).toEqual([{ id: "pane-probe", title: "Pane Probe", plugin: "test-plugin", rows: 12 }]);
    expect(JSON.stringify(started.abovePrompt)).toContain("AbovePrompt count=0");
    expect(JSON.stringify(started.pane)).toContain("Count: 0");
    expect(started.logs).toEqual(["fixture attached"]);

    const initialize = fake.requestsOf("initialize");
    expect(initialize).toHaveLength(1);
    const attach = fake.requestsOf("ui_attach");
    expect(attach).toHaveLength(1);
    expect(attach[0]).toMatchObject({
      subtype: "ui_attach",
      surface: "desktop",
      client_id: "xacpx-exp",
      viewport: { columns: 100, rows: 40, isFullscreen: false },
      draws: ["Input", "Select", "Progress"],
    });
    const renders = fake.requestsOf("ui_render");
    expect(renders).toHaveLength(2);
    expect(renders[0]).toMatchObject({ component: "AbovePrompt", instance_id: "above-prompt", props: {}, client_id: "xacpx-exp" });
    expect(renders[1]).toMatchObject({ component: "Pane", instance_id: "pane-probe", props: {}, client_id: "xacpx-exp" });

    const pressed = await bridge.press({ type: "press", plugin: "test-plugin", handle: 100, key: "above-inc" });
    expect(pressed.lastActionResult).toEqual({ handled: true, element: "above-inc" });
    expect(JSON.stringify(pressed.abovePrompt)).toContain("AbovePrompt count=1");
    expect(fake.requestsOf("ui_press").at(-1)).toMatchObject({
      subtype: "ui_press",
      surface: "desktop",
      client_id: "xacpx-exp",
      plugin: "test-plugin",
      handle: 100,
      key: "above-inc",
    });

    const input = await bridge.input({
      type: "input",
      plugin: "test-plugin",
      handle: 201,
      kind: "change",
      value: "hello",
      key: "note",
      component: "Pane",
      instanceId: "pane-probe",
    });
    expect(input.lastActionResult).toEqual({ handled: true, element: "note", value: "hello" });
    expect(fake.requestsOf("ui_input").at(-1)).toMatchObject({
      subtype: "ui_input",
      surface: "desktop",
      client_id: "xacpx-exp",
      plugin: "test-plugin",
      handle: 201,
      kind: "change",
      value: "hello",
      key: "note",
      component: "Pane",
      instance_id: "pane-probe",
    });

    const select = await bridge.select({
      type: "select",
      plugin: "test-plugin",
      handle: 202,
      value: "b",
      key: "mode",
      component: "Pane",
      instanceId: "pane-probe",
    });
    expect(select.lastActionResult).toEqual({ handled: true, element: "mode", value: "b" });
    expect(fake.requestsOf("ui_select").at(-1)).toMatchObject({
      subtype: "ui_select",
      surface: "desktop",
      client_id: "xacpx-exp",
      plugin: "test-plugin",
      handle: 202,
      value: "b",
      key: "mode",
      component: "Pane",
      instance_id: "pane-probe",
    });

    const closed = bridge.close();
    await closed;
    expect(fake.requestsOf("ui_detach")).toHaveLength(1);
    expect(fake.killed).toBe(true);
    expect(bridge.snapshot().connected).toBe(false);
  });

  test("surfaces protocol errors and timeout cleanup", async () => {
    const silent = new FakeClaudeProcess();
    silent.silent = true;
    const bridge = new ClaudeModPaneBridge({
      enabled: true,
      claudeBinary: "/fake/claude",
      spawn: () => silent,
      requestTimeoutMs: 30,
      paneWaitMs: 30,
    });
    await expect(bridge.start()).rejects.toThrow("Claude control timeout: initialize");
    expect(silent.killed).toBe(true);
    expect(bridge.snapshot().connected).toBe(false);
  });
});
