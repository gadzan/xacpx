import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkbench, createXacpxClient, describeXacpxError, XACPX_OFFICIAL_DOMAIN_IDS, XacpxRpcError } from "../../sdk/xacpx-client";

type Call = { url: string; init?: RequestInit };

function json(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function harness(routes: Record<string, (call: Call) => unknown>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const path = String(input).replace(/^https?:\/\/[^/]+/, "");
    const route = routes[`${init?.method ?? "GET"} ${path}`] ?? routes[path];
    if (!route) return json({ code: "not-found" }, 404);
    return json(route({ url: String(input), init }));
  });
  return { calls, fetch };
}

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  closed = false;
  constructor(public readonly url: string) {
    FakeSocket.instances.push(this);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  send(): void {}
  emit(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

afterEach(() => {
  FakeSocket.instances = [];
  vi.useRealTimers();
  delete window.__xacpxWebReady;
});

describe("createXacpxClient", () => {
  it("caches host config and routes local RPC through /api/rpc", async () => {
    const { calls, fetch } = harness({
      "/api/config": () => ({ hostMode: "local", defaultInstanceId: "i1" }),
      "POST /api/rpc": ({ init }) => ({ ok: true, data: { echo: JSON.parse(String(init?.body)).input } }),
    });
    const client = createXacpxClient({ fetch });
    const [first, second] = await Promise.all([client.config(), client.config()]);
    expect(first.hostMode).toBe("local");
    expect(second.defaultInstanceId).toBe("i1");
    expect(calls.filter((call) => call.url === "/api/config")).toHaveLength(1);

    const result = await client.rpc<{ echo: unknown }>("threads.list", { limit: 2 });
    expect(result.echo).toEqual({ limit: 2 });
    const rpcCall = calls.find((call) => call.url === "/api/rpc")!;
    expect(rpcCall.init?.method).toBe("POST");
    expect(rpcCall.init?.credentials).toBe("include");
    expect(JSON.parse(String(rpcCall.init?.body))).toEqual({ name: "threads.list", input: { limit: 2 } });
    client.dispose();
  });

  it("resolves relay instances from input, options, config, then the first online instance", async () => {
    const { calls, fetch } = harness({
      "/api/config": () => ({ hostMode: "relay", defaultInstanceId: "default" }),
      "/api/instances": () => ({
        instances: [
          { id: "offline", online: false },
          { id: "online", online: true },
        ],
      }),
      "POST /api/instances/default/rpc": () => ({ ok: true, data: "default" }),
      "POST /api/instances/explicit/rpc": () => ({ ok: true, data: "explicit" }),
      "POST /api/instances/from-input/rpc": () => ({ ok: true, data: "from-input" }),
    });
    const client = createXacpxClient({ fetch });
    expect(await client.rpc("a")).toBe("default");
    expect(await client.rpc("a", {}, { instanceId: "explicit" })).toBe("explicit");
    expect(await client.rpc("a", { executionInstanceId: "from-input" })).toBe("from-input");

    const noDefault = createXacpxClient({
      fetch: harness({
        "/api/config": () => ({ hostMode: "relay" }),
        "/api/instances": () => ({ instances: [{ id: "offline", online: false }, { id: "online", online: true }] }),
        "POST /api/instances/online/rpc": () => ({ ok: true, data: "picked" }),
      }).fetch,
    });
    expect(await noDefault.rpc("a")).toBe("picked");
    expect(calls.some((call) => call.url === "/api/instances/online/rpc")).toBe(false);
    client.dispose();
    noDefault.dispose();
  });

  it("adds bearer auth, supports login/logout, schema, and typed errors", async () => {
    const { calls, fetch } = harness({
      "/api/config": () => ({ hostMode: "relay", defaultInstanceId: "i1" }),
      "/api/me": () => ({ id: "me" }),
      "/api/login": () => ({ ok: true }),
      "/api/logout": () => ({ ok: true }),
      "/api/rpc/schema?instanceId=i1": () => ({ version: 3, rpcs: [] }),
      "POST /api/instances/i1/rpc": () => ({ ok: false, code: "denied", message: "nope" }),
    });
    const client = createXacpxClient({ fetch, token: "secret" });
    await client.me();
    const auth = new Headers(calls[0]?.init?.headers).get("authorization");
    expect(auth).toBe("Bearer secret");
    expect(await client.schema("i1")).toMatchObject({ version: 3 });

    await client.login("fresh");
    expect(calls.find((call) => call.url === "/api/login")?.init?.body).toBe(JSON.stringify({ token: "fresh" }));
    await client.me();
    expect(new Headers(calls.filter((call) => call.url === "/api/me").at(-1)?.init?.headers).get("authorization")).toBe("Bearer fresh");
    await client.logout();
    await client.me();
    expect(new Headers(calls.filter((call) => call.url === "/api/me").at(-1)?.init?.headers).get("authorization")).toBeNull();

    await expect(client.rpc("x")).rejects.toMatchObject({ code: "denied", status: 200 });
    expect(describeXacpxError(new XacpxRpcError("bad", 500, "detail"))).toBe("detail");
    client.dispose();
  });

  it("exposes web shell RPCs and relay account helpers", async () => {
    const { calls, fetch } = harness({
      "/api/config": () => ({ hostMode: "local" }),
      "POST /api/rpc": ({ init }) => ({ ok: true, data: { name: JSON.parse(String(init?.body)).name } }),
      "/api/account/web-shell": ({ init }) => ({ mode: init?.method === "DELETE" ? "builtin" : "instance" }),
    });
    const client = createXacpxClient({ fetch });
    expect(await client.webShell.status()).toEqual({ name: "plugin.web_shell.status" });
    expect(await client.webShell.activate("D:/shell")).toMatchObject({ name: "plugin.web_shell.activate" });
    await client.webShell.reset();
    expect(calls.filter((call) => call.url === "/api/rpc").map((call) => JSON.parse(String(call.init?.body)).name)).toEqual([
      "plugin.web_shell.status",
      "plugin.web_shell.activate",
      "plugin.web_shell.reset",
    ]);

    expect(await client.webShell.relayStatus()).toMatchObject({ mode: "instance" });
    await client.webShell.setRelayMode({ mode: "instance", instanceId: "i2" });
    expect(calls.find((call) => call.url === "/api/account/web-shell" && call.init?.method === "PUT")?.init?.body).toContain("i2");
    expect(await client.webShell.resetRelay()).toMatchObject({ mode: "builtin" });
    expect(client.rescueUrl()).toBe("/?safe=1");
    client.dispose();
  });

  it("streams filtered events, reconnects with backoff, and stops on dispose", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => json({ hostMode: "local" }));
    const client = createXacpxClient({
      fetch,
      WebSocket: FakeSocket as unknown as typeof WebSocket,
      location: { protocol: "http:", host: "127.0.0.1:7138" },
      reconnect: { baseDelayMs: 100, maxDelayMs: 400 },
    });
    const wildcard: unknown[] = [];
    const typed: unknown[] = [];
    const offAll = client.on("*", (event) => wildcard.push(event));
    client.on("thread.updated", (event) => typed.push(event));
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe("ws://127.0.0.1:7138/ws/rpc");
    FakeSocket.instances[0]!.open();
    FakeSocket.instances[0]!.emit({ type: "thread.updated", threadId: "t1" });
    FakeSocket.instances[0]!.emit({ type: "other", payload: 1 });
    expect(wildcard).toHaveLength(2);
    expect(typed).toEqual([{ type: "thread.updated", threadId: "t1" }]);

    FakeSocket.instances[0]!.drop();
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.drop();
    await vi.advanceTimersByTimeAsync(200);
    expect(FakeSocket.instances).toHaveLength(3);

    offAll();
    client.dispose();
    const before = FakeSocket.instances.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.instances).toHaveLength(before);
    expect(FakeSocket.instances[2]?.closed).toBe(true);
  });

  it("createWorkbench rejects unknown domain ids at assembly (DEV-022 A)", () => {
    expect(() => createWorkbench({ plugins: ["plugin-nope"] })).toThrow(/unknown official plugin domain/);
    // Historical fragment ids are not domains either.
    expect(() => createWorkbench({ plugins: ["plugin-git"] })).toThrow(/unknown official plugin domain/);
  });

  it("createWorkbench resolves the effective set from the host directory and gates probes locally", async () => {
    const { calls, fetch } = harness({
      "GET /api/config": () => ({ hostMode: "local" }),
      "POST /api/rpc": (call) => {
        const body = JSON.parse(String(call.init?.body ?? "{}")) as { name: string };
        if (body.name === "plugins.list") {
          return {
            ok: true,
            data: {
              plugins: [
                { id: "plugin-files", enabled: true },
                { id: "plugin-team", enabled: false },
                { id: "plugin-scheduler", enabled: true },
              ],
            },
          };
        }
        return { ok: true, data: { echoed: body.name } };
      },
    });
    const wb = createWorkbench({ fetch, plugins: ["plugin-files", "plugin-team", "plugin-bots"] });
    const resolved = await wb.domains();
    expect(resolved.enabled).toEqual(["plugin-files"]);
    expect(resolved.disabled).toEqual(["plugin-team"]);
    expect(resolved.missing).toEqual(["plugin-bots"]);
    expect(wb.isEnabled("plugin-files")).toBe(true);
    expect(wb.isEnabled("plugin-team")).toBe(false);
    expect(wb.isEnabled("plugin-bots")).toBe(false);
    // Disabled/missing domain probes never reach the wire.
    const before = calls.length;
    await expect(wb.rpc("plugin.collab.list")).rejects.toMatchObject({ code: "plugin-disabled" });
    await expect(wb.rpc("plugin.bots.list")).rejects.toMatchObject({ code: "plugin-disabled" });
    expect(calls).toHaveLength(before);
    // Enabled domain + non-domain names pass through on the same client.
    await expect(wb.rpc("plugin.files.tree", { path: "" })).resolves.toEqual({ echoed: "plugin.files.tree" });
    await expect(wb.rpc("threads.list", {})).resolves.toEqual({ echoed: "threads.list" });
    wb.dispose();
  });

  it("createWorkbench defaults to the full preset and [] to the kernel-only shell", async () => {
    const { fetch } = harness({
      "GET /api/config": () => ({ hostMode: "local" }),
      "POST /api/rpc": () => ({ ok: true, data: { plugins: [] } }),
    });
    const full = createWorkbench({ fetch });
    expect(full.selectedPlugins).toEqual([...XACPX_OFFICIAL_DOMAIN_IDS]);
    const resolved = await full.domains();
    expect(resolved.enabled).toEqual([]);
    expect(resolved.missing).toEqual([...XACPX_OFFICIAL_DOMAIN_IDS]);
    const shell = createWorkbench({ fetch, plugins: [] });
    expect(shell.selectedPlugins).toEqual([]);
    const shellResolved = await shell.domains();
    expect(shellResolved).toEqual({ enabled: [], disabled: [], missing: [], listed: [] });
    await expect(shell.rpc("plugin.scheduler.list")).rejects.toMatchObject({ code: "plugin-disabled" });
    full.dispose();
    shell.dispose();
  });

  it("sends the ready heartbeat only when asked or after mount", async () => {
    const ready = vi.fn();
    window.__xacpxWebReady = ready;
    const fetch = vi.fn(async () => json({ hostMode: "local" }));
    createXacpxClient({ fetch }).ready();
    expect(ready).toHaveBeenCalledTimes(1);
    createXacpxClient({ fetch, autoReady: true });
    expect(ready).toHaveBeenCalledTimes(2);
  });
});
