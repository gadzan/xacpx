import { expect, test } from "bun:test";

import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";
import { Service } from "cordis";

import { createXacpxKernel } from "../../../src/kernel/index.js";
import { RuntimeService, type RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const fakeRuntime = () => {
  const calls: string[] = [];
  return {
    calls,
    createEngine: (): RuntimeEngineLike => ({
      start: () => { calls.push("start"); },
      dispose: async () => { calls.push("dispose"); },
    }),
  };
};

test("inject resolves a dependency and cascades reload through registry.replace", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  const seen: number[] = [];

  class BaseA extends Service {
    readonly value = 1;
    constructor(ctx: import("cordis").Context) { super(ctx, "base"); }
  }
  class BaseB extends Service {
    readonly value = 2;
    constructor(ctx: import("cordis").Context) { super(ctx, "base"); }
  }
  class Consumer extends Service {
    static inject = ["base"] as const;
    constructor(ctx: import("cordis").Context) {
      super(ctx, "consumer");
      seen.push((ctx as unknown as { base: BaseA }).base.value);
      ctx.effect(() => () => { seen.push(-1); }, "consumer");
    }
  }

  try {
    await kernel.plugin(BaseA);
    await kernel.plugin(Consumer);
    const fibers = kernel.registry.replace(BaseA, BaseB);
    await Promise.all(fibers.map((fiber) => fiber.await()));
    expect(seen).toEqual([1, -1, 2]);
  } finally {
    await kernel.stop();
  }
});

test("a plugin's RPC and hook disappear with its Cordis fiber", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  let hooks = 0;
  const demo = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.demo.ping", "demo", s.object({}), s.object({ pong: s.boolean() })),
      () => ({ pong: true }),
    );
    ctx.on("thread/turn.before", () => { hooks += 1; });
  };
  demo.inject = ["rpc"];

  try {
    kernel.plugins.register({ id: "demo", name: "Demo", version: "1.0.0", component: demo });
    const enabled = await kernel.plugins.set("demo", true);
    expect(enabled.enabled).toBe(true);
    expect(enabled.rpcs.map((rpc) => rpc.name)).toEqual(["plugin.demo.ping"]);
    await expect(kernel.rpc.dispatch("plugin.demo.ping", {})).resolves.toEqual({ pong: true });
    kernel.emit("thread/turn.before", { threadId: "t1", turnId: "turn1", input: { text: "hi" } });
    expect(hooks).toBe(1);

    const disabled = await kernel.plugins.set("demo", false);
    expect(disabled.enabled).toBe(false);
    expect(disabled.rpcs).toEqual([]);
    expect(kernel.rpc.has("plugin.demo.ping")).toBe(false);
    kernel.emit("thread/turn.before", { threadId: "t1", turnId: "turn2", input: { text: "again" } });
    expect(hooks).toBe(1);
  } finally {
    await kernel.stop();
  }
});

test("plugins.replace hot-swaps a component without leaking the old RPC", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  const make = (answer: string) => {
    const plugin = (ctx: import("cordis").Context) => {
      ctx.rpc.register(
        defineRpc("plugin.demo.answer", "demo", s.object({}), s.object({ answer: s.string() })),
        () => ({ answer }),
      );
    };
    plugin.inject = ["rpc"];
    return plugin;
  };

  try {
    kernel.plugins.register({ id: "demo", component: make("v1") });
    await kernel.plugins.set("demo", true);
    await expect(kernel.rpc.dispatch("plugin.demo.answer", {})).resolves.toEqual({ answer: "v1" });
    await kernel.plugins.replace("demo", make("v2"));
    await expect(kernel.rpc.dispatch("plugin.demo.answer", {})).resolves.toEqual({ answer: "v2" });
    await kernel.plugins.set("demo", false);
    expect(kernel.rpc.has("plugin.demo.answer")).toBe(false);
  } finally {
    await kernel.stop();
  }
});

test("a component that fails to load leaves the plugin host clean and reloadable", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  const broken = () => { throw new Error("boom"); };
  broken.inject = ["rpc"];
  const working = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.demo.ping", "demo", s.object({}), s.object({ pong: s.boolean() })),
      () => ({ pong: true }),
    );
  };
  working.inject = ["rpc"];

  try {
    kernel.plugins.register({ id: "demo", component: broken });
    await expect(kernel.plugins.set("demo", true)).rejects.toThrow("boom");
    expect(kernel.plugins.list()[0]?.enabled).toBe(false);

    await kernel.plugins.replace("demo", working);
    await kernel.plugins.set("demo", true);
    await expect(kernel.rpc.dispatch("plugin.demo.ping", {})).resolves.toEqual({ pong: true });
  } finally {
    await kernel.stop();
  }
});

test("a legacy channel plugin shape is accepted as a channel/register block", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  const seen: unknown[] = [];
  try {
    kernel.on("channel/register", (channels) => { seen.push(...channels); });
    kernel.plugins.register({ id: "legacy", channels: [{ id: "demo", type: "demo" }] });
    await kernel.plugins.set("legacy", true);
    expect(seen).toEqual([{ id: "demo", type: "demo" }]);
  } finally {
    await kernel.stop();
  }
});

test("plugins.list and plugins.set are the same manifest RPCs the UI calls", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  const demo = (ctx: import("cordis").Context) => {
    ctx.rpc.register(
      defineRpc("plugin.demo.echo", "demo", s.object({ text: s.string() }), s.object({ text: s.string() })),
      (input) => ({ text: input.text }),
    );
  };
  demo.inject = ["rpc"];

  try {
    kernel.plugins.register({ id: "demo", name: "Demo", version: "1.2.3", component: demo });
    const before = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean }> };
    expect(before.plugins).toEqual([{ id: "demo", name: "Demo", version: "1.2.3", enabled: false, revision: 0, rpcs: [] }]);
    const after = await kernel.rpc.dispatch("plugins.set", { pluginId: "demo", enabled: true }) as { plugin: { enabled: boolean } };
    expect(after.plugin.enabled).toBe(true);
    await expect(kernel.rpc.dispatch("plugin.demo.echo", { text: "hello" })).resolves.toEqual({ text: "hello" });
  } finally {
    await kernel.stop();
  }
});

test("plugins.list follows custom RPC prefixes declared by a plugin", async () => {
  const kernel = await createXacpxKernel({ runtime: { createEngine: fakeRuntime().createEngine } });
  const demo = (ctx: import("cordis").Context) => {
    const ping = (name: string) => ctx.rpc.register(
      defineRpc(name, "demo", s.object({}), s.object({ ok: s.boolean() })),
      () => ({ ok: true }),
    );
    ping("plugin.demo.echo");
    ping("plugin.acme.ping");
  };
  demo.inject = ["rpc"];
  try {
    kernel.plugins.register({
      id: "demo",
      name: "Demo",
      component: demo,
      rpcPrefixes: ["plugin.acme."],
    });
    await kernel.plugins.set("demo", true);
    const listed = await kernel.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; rpcs: Array<{ name: string }> }>;
    };
    expect(listed.plugins[0]?.rpcs.map((rpc) => rpc.name).sort())
      .toEqual(["plugin.acme.ping", "plugin.demo.echo"]);
  } finally {
    await kernel.stop();
  }
});

test("a failing setup disposes the runtime it already started", async () => {
  const runtime = fakeRuntime();
  await expect(createXacpxKernel({
    runtime: { createEngine: runtime.createEngine },
    setup: () => { throw new Error("setup failed"); },
  })).rejects.toThrow("setup failed");
  expect(runtime.calls).toEqual(["start", "dispose"]);
});

test("RuntimeService starts once and stop() disposes it idempotently", async () => {
  const runtime = fakeRuntime();
  const kernel = await createXacpxKernel({ runtime: { createEngine: runtime.createEngine } });
  expect(runtime.calls).toEqual(["start"]);
  expect(kernel.runtimeEngine).toBeInstanceOf(RuntimeService);
  await Promise.all([kernel.stop(), kernel.stop()]);
  expect(runtime.calls).toEqual(["start", "dispose"]);
});
