import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RpcRegistry } from "@ganglion/xacpx-relay-protocol";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { PluginStorageManager } from "../../../src/kernel/plugin-storage.js";
import { pluginRemoteControl } from "../../../src/kernel/plugins/wave19-remote-control/remote-control-plugin.js";
import { pluginDesktopStream } from "../../../src/kernel/plugins/wave27-desktop-stream/desktop-stream-plugin.js";
import {
  DESKTOP_STREAM_HARD_CAPS,
  DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS,
} from "../../../src/kernel/plugins/wave27-desktop-stream/ids.js";
import {
  buildMjpegCaptureArgs,
  desktopCaptureSupport,
  splitMjpegFrames,
  type CaptureCommand,
  type FrameSource,
} from "../../../src/kernel/plugins/wave27-desktop-stream/capture.js";
import {
  desktopStreamFrameBudgetBytes,
  desktopStreamWireBudgetBytes,
  desktopStreamWireBytesPerSecond,
  desktopStreamProfile,
  desktopStreamStillProfile,
} from "../../../src/kernel/plugins/wave27-desktop-stream/profile.js";

const roots: string[] = [];
const open = new Set<BootedXacpxKernel>();

function rootDir(): string {
  const root = mkdtempSync(join(tmpdir(), "xacpx-desktop-stream-"));
  roots.push(root);
  return root;
}

function mockEngine() {
  return {
    options: {},
    start() {},
    async dispose() {},
    async prompt(input: { text: string }) {
      return { text: `echo:${input.text}` };
    },
    async cancel() {
      return { cancelled: true, message: "cancelled" };
    },
  } satisfies RuntimeEngineLike;
}

function jpeg(size: number, fill = 0x41): Buffer {
  const body = Buffer.alloc(Math.max(0, size - 4), fill);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), body, Buffer.from([0xff, 0xd9])]);
}

/** A frame source the test drives by hand, so no ffmpeg is involved. */
function manualSource() {
  const pending: Buffer[] = [];
  const waiters: Array<{ resolve: (frame: Buffer) => void; reject: (error: Error) => void }> = [];
  let stopped = false;
  const source: FrameSource = {
    next: () => {
      const queued = pending.shift();
      if (queued) return Promise.resolve(queued);
      if (stopped) return Promise.reject(new Error("stopped"));
      return new Promise<Buffer>((resolve, reject) => waiters.push({ resolve, reject }));
    },
    stop: () => {
      stopped = true;
      while (waiters.length) waiters.shift()!.reject(new Error("stopped"));
    },
  };
  return {
    source,
    push(frame: Buffer) {
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(frame);
      else pending.push(frame);
    },
    get stopped() {
      return stopped;
    },
  };
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  registry: RpcRegistry;
  commands: CaptureCommand[];
  source: ReturnType<typeof manualSource>;
  stills: number;
  now: { value: number };
  dispatch: (name: string, input?: Record<string, unknown>) => Promise<unknown>;
}

function harness(options: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  encoderPresent?: boolean;
  stills?: Buffer;
  refitFrame?: (frame: Buffer, budgetBytes: number) => Promise<Buffer | null>;
} = {}): Harness {
  const manager = new PluginStorageManager({ rootDir: rootDir() });
  const registry = new RpcRegistry();
  const commands: CaptureCommand[] = [];
  const source = manualSource();
  const now = { value: 1_700_000_000_000 };
  const stills = { count: 0 };
  const ctx = {
    storage: manager.create("plugin-desktop-stream"),
    threads: { core: { getThread: (id: string) => ({ id, kind: "direct" }) } },
    rpc: {
      register: (def: never, handler: never) => registry.register(def, handler as never),
      dispatch: (name: string, input: unknown) => registry.dispatch(name, input),
      has: (name: string) => registry.has(name),
    },
    on: () => {},
    inject: (deps: string[], callback: (sub: unknown) => void) => {
      if (deps.includes("mcp")) callback({ mcp: { registerTool: () => () => {} } });
    },
    effect: (factory: () => () => void) => { factory(); },
  };
  pluginRemoteControl(ctx as never, {
    getInstanceId: () => "i1",
    desktopAvailable: true,
    webrtcSignalingReady: true,
    udpSend: async () => {},
    now: () => now.value,
  });
  pluginDesktopStream(ctx as never, {
    getInstanceId: () => "i1",
    platform: options.platform ?? "linux",
    env: options.env ?? { DISPLAY: ":0" },
    probeEncoder: async () => (options.encoderPresent === false ? { present: false, error: "ffmpeg not found" } : { present: true, version: "6.1.1" }),
    startCapture: (command) => {
      commands.push(command);
      return source.source;
    },
    captureStill: async () => {
      stills.count += 1;
      return options.stills ?? jpeg(1_024, 0x30 + stills.count);
    },
    refitFrame: options.refitFrame ?? (async () => null),
    now: () => now.value,
  });
  return {
    registry,
    commands,
    source,
    get stills() {
      return stills.count;
    },
    now,
    dispatch: (name, input = {}) => registry.dispatch(name, input),
  };
}

async function acquireLease(h: Harness): Promise<string> {
  const acquired = await h.dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice", holderName: "Alice" }) as {
    lease: { leaseId: string };
  };
  return acquired.lease.leaseId;
}

afterEach(async () => {
  for (const boot of [...open]) {
    open.delete(boot);
    await boot.stop().catch(() => {});
  }
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

describe("desktop stream profiles", () => {
  it("defaults to a relay-sized picture instead of full-quality video", () => {
    const profile = desktopStreamProfile();
    expect(profile).toMatchObject({ quality: "relay", maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280 });
    expect(profile.maxFps).toBeLessThan(30);
  });

  it("clamps bitrate, frame rate and resolution to the hard caps", () => {
    const profile = desktopStreamProfile("hd", { maxBitrateKbps: 99_000, maxFps: 120, maxEdge: 7_680 });
    expect(profile.maxBitrateKbps).toBe(DESKTOP_STREAM_HARD_CAPS.maxBitrateKbps);
    expect(profile.maxFps).toBe(DESKTOP_STREAM_HARD_CAPS.maxFps);
    expect(profile.maxEdge).toBe(DESKTOP_STREAM_HARD_CAPS.maxEdge);
    expect(DESKTOP_STREAM_HARD_CAPS.maxFps).toBe(30);
  });

  it("keeps the still-frame path at one frame per second", () => {
    const still = desktopStreamStillProfile(desktopStreamProfile("hd"));
    expect(still.maxFps).toBe(1);
    expect(still.maxEdge).toBeLessThanOrEqual(DESKTOP_STREAM_HARD_CAPS.maxEdge);
  });

  it("derives a per-frame byte budget from the bitrate cap", () => {
    const profile = desktopStreamProfile();
    const budget = desktopStreamFrameBudgetBytes(profile);
    expect(budget).toBeGreaterThan(0);
    // The budget is binary bytes; the wire (base64 + envelope) is what the
    // relay really carries, and it must stay inside the nominal bitrate.
    expect(desktopStreamWireBytesPerSecond(profile)).toBe(187_500);
    const wire = desktopStreamWireBudgetBytes(profile);
    expect(wire).toBe(12_500);
    expect(wire * profile.maxFps).toBeLessThanOrEqual(187_500);
    expect(Math.ceil(budget * 4 / 3) + 256).toBeLessThanOrEqual(wire);
  });

  it("keeps a static picture off the wire: a reused frame carries no bytes", async () => {
    const h = harness();
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };
    const first = jpeg(4_096, 0x61);
    h.source.push(first);
    await tick();
    const a = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as {
      dataBase64: string;
      reused: boolean;
      bytes: number;
    };
    expect(a.reused).toBe(false);
    expect(a.dataBase64.length).toBeGreaterThan(0);
    const b = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as {
      dataBase64: string;
      reused: boolean;
      bytes: number;
    };
    expect(b.reused).toBe(true);
    expect(b.dataBase64).toBe("");
    expect(b.bytes).toBe(0);
  });

  it("refuses a still that exceeds the frame budget instead of shipping it whole", async () => {
    const h = harness({ stills: jpeg(500_000, 0x77) });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      frameBudgetBytes: number;
    };
    expect(opened.frameBudgetBytes).toBeLessThan(500_000);
    await expect(h.dispatch("plugin.desktop_stream.screenshot", { instanceId: "i1", streamId: opened.streamId }))
      .rejects.toMatchObject({ code: "stream-frame-unavailable" });
  });

  it("does not resend an identical still", async () => {
    const same = jpeg(2_048, 0x55);
    const h = harness({ stills: same });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };
    const first = await h.dispatch("plugin.desktop_stream.screenshot", { instanceId: "i1", streamId: opened.streamId }) as {
      dataBase64: string;
      reused: boolean;
      seq: number;
    };
    expect(first.reused).toBe(false);
    expect(first.dataBase64.length).toBeGreaterThan(0);
    h.now.value += DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS + 1;
    const second = await h.dispatch("plugin.desktop_stream.screenshot", { instanceId: "i1", streamId: opened.streamId }) as {
      dataBase64: string;
      reused: boolean;
      seq: number;
    };
    expect(second.reused).toBe(true);
    expect(second.dataBase64).toBe("");
    expect(second.seq).toBeGreaterThan(first.seq);
  });
});

describe("capture command", () => {
  it("encodes with MJPEG at the capped rate and never asks for an RFB tunnel", () => {
    const support = desktopCaptureSupport("linux", { DISPLAY: ":0" });
    const command = buildMjpegCaptureArgs(support, desktopStreamProfile(), { DISPLAY: ":0" });
    expect(command.file).toBe("ffmpeg");
    expect(command.args).toContain("mjpeg");
    expect(command.args).toContain("x11grab");
    expect(command.args.join(" ")).not.toContain("vnc");
    expect(command.args[command.args.indexOf("-r") + 1]).toBe("15");
    expect(command.args.join(" ")).toContain("min(iw,1280)");
  });

  it("refuses to build a command on a platform without capture", () => {
    const support = desktopCaptureSupport("darwin", {});
    expect(support.supported).toBe(false);
    expect(support.reason).toContain("ScreenCaptureKit");
    expect(() => buildMjpegCaptureArgs(support, desktopStreamProfile(), {})).toThrow();
  });

  it("names the missing display on Linux instead of pretending capture works", () => {
    const support = desktopCaptureSupport("linux", {});
    expect(support.supported).toBe(false);
    expect(support.reason).toContain("DISPLAY");
  });

  it("splits an MJPEG byte stream into whole frames and keeps the partial tail", () => {
    const first = jpeg(64, 0x10);
    const second = jpeg(48, 0x20);
    const partial = Buffer.from([0xff, 0xd8, 0x01, 0x02]);
    const { frames, rest } = splitMjpegFrames(Buffer.concat([first, second, partial]));
    expect(frames).toHaveLength(2);
    expect(frames[0]).toEqual(first);
    expect(frames[1]).toEqual(second);
    expect(rest).toEqual(partial);
  });
});

describe("desktop stream plugin", () => {
  it("reports encoded-only transports, the caps and the still-frame interval", async () => {
    const h = harness();
    const status = await h.dispatch("plugin.desktop_stream.status", { instanceId: "i1" }) as {
      available: boolean;
      mode: string;
      codec: string;
      transports: string[];
      profile: { maxBitrateKbps: number; maxFps: number; maxEdge: number };
      leaseRequired: boolean;
      screenshotIntervalMs: number;
      encoder: { present: boolean; version?: string };
    };
    expect(status.available).toBe(true);
    expect(status.mode).toBe("encoded");
    expect(status.codec).toBe("image/jpeg");
    expect(status.transports).toEqual(["direct", "relay", "screenshots"]);
    expect(status.transports).not.toContain("rfb");
    expect(status.profile).toMatchObject({ maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280 });
    expect(status.leaseRequired).toBe(true);
    expect(status.screenshotIntervalMs).toBe(DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS);
    expect(status.encoder).toMatchObject({ present: true, version: "6.1.1" });
  });

  it("says which platforms cannot capture instead of opening a stream", async () => {
    const mac = harness({ platform: "darwin", env: {} });
    const status = await mac.dispatch("plugin.desktop_stream.status", { instanceId: "i1" }) as {
      available: boolean;
      capture: { supported: boolean; reason?: string };
    };
    expect(status.available).toBe(false);
    expect(status.capture.supported).toBe(false);
    expect(status.capture.reason).toContain("ScreenCaptureKit");
    await expect(mac.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }))
      .rejects.toMatchObject({ code: "stream-unavailable" });

    const noEncoder = harness({ encoderPresent: false });
    const missing = await noEncoder.dispatch("plugin.desktop_stream.status", { instanceId: "i1" }) as { available: boolean };
    expect(missing.available).toBe(false);
    await expect(noEncoder.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }))
      .rejects.toMatchObject({ code: "stream-unavailable" });
  });

  it("requires the remote-control lease before it starts encoding", async () => {
    const h = harness();
    await expect(h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }))
      .rejects.toMatchObject({ code: "stream-lease-required" });
    expect(h.commands).toHaveLength(0);

    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      mode: string;
      degraded: boolean;
      profile: { maxFps: number };
    };
    expect(opened.mode).toBe("encoded");
    expect(opened.degraded).toBe(false);
    expect(h.commands).toHaveLength(1);
    expect(h.commands[0].args).toContain("mjpeg");
    expect(h.commands[0].args[h.commands[0].args.indexOf("-r") + 1]).toBe(String(opened.profile.maxFps));
  });

  it("serves encoded frames and drops a frame that would blow the byte budget", async () => {
    const h = harness();
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      frameBudgetBytes: number;
    };
    await expect(h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }))
      .rejects.toMatchObject({ code: "stream-frame-unavailable" });

    h.source.push(jpeg(opened.frameBudgetBytes + 4_096, 0x50));
    await tick();
    await expect(h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }))
      .rejects.toMatchObject({ code: "stream-frame-unavailable" });

    const good = jpeg(4_096, 0x60);
    h.source.push(good);
    await tick();
    const frame = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as {
      dataBase64: string;
      bytes: number;
      reused: boolean;
      dropped: number;
      contentType: string;
    };
    expect(frame.contentType).toBe("image/jpeg");
    expect(frame.bytes).toBe(good.length);
    expect(Buffer.from(frame.dataBase64, "base64").equals(good)).toBe(true);
    expect(frame.reused).toBe(false);
    expect(frame.dropped).toBe(1);

    const again = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as { reused: boolean };
    expect(again.reused).toBe(true);
  });

  it("refits an over-budget frame once and serves it when it fits", async () => {
    let refitCalls = 0;
    const small = jpeg(2_048, 0x51);
    const h = harness({
      refitFrame: async (frame, budgetBytes) => {
        refitCalls += 1;
        expect(frame.length).toBeGreaterThan(budgetBytes);
        return small;
      },
    });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      frameBudgetBytes: number;
    };
    h.source.push(jpeg(opened.frameBudgetBytes + 4_096, 0x50));
    await tick();
    const frame = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as {
      dataBase64: string;
      bytes: number;
      dropped: number;
    };
    expect(refitCalls).toBe(1);
    expect(frame.bytes).toBe(small.length);
    expect(Buffer.from(frame.dataBase64, "base64").equals(small)).toBe(true);
    expect(frame.dropped).toBe(0);
  });

  it("drops the frame when the refit is still over budget", async () => {
    let refitCalls = 0;
    const h = harness({
      refitFrame: async (frame) => {
        refitCalls += 1;
        return frame;
      },
    });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      frameBudgetBytes: number;
    };
    h.source.push(jpeg(opened.frameBudgetBytes + 4_096, 0x50));
    await tick();
    await expect(h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }))
      .rejects.toMatchObject({ code: "stream-frame-unavailable" });

    h.source.push(jpeg(4_096, 0x60));
    await tick();
    const frame = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as { dropped: number };
    expect(refitCalls).toBe(1);
    expect(frame.dropped).toBe(1);
  });

  it("drops the frame when the refit returns an empty buffer", async () => {
    let refitCalls = 0;
    const h = harness({
      refitFrame: async () => {
        refitCalls += 1;
        return Buffer.alloc(0);
      },
    });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      frameBudgetBytes: number;
    };
    h.source.push(jpeg(opened.frameBudgetBytes + 4_096, 0x50));
    await tick();
    await expect(h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }))
      .rejects.toMatchObject({ code: "stream-frame-unavailable" });

    const good = jpeg(4_096, 0x60);
    h.source.push(good);
    await tick();
    const frame = await h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }) as {
      seq: number;
      bytes: number;
      dropped: number;
    };
    expect(refitCalls).toBe(1);
    expect(frame.seq).toBe(1);
    expect(frame.bytes).toBe(good.length);
    expect(frame.dropped).toBe(1);
  });

  it("throttles the degraded still path to one frame a second", async () => {
    const h = harness();
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };

    const first = await h.dispatch("plugin.desktop_stream.screenshot", { instanceId: "i1", streamId: opened.streamId }) as { reused: boolean };
    expect(first.reused).toBe(false);
    expect(h.stills).toBe(1);

    const second = await h.dispatch("plugin.desktop_stream.screenshot", { instanceId: "i1", streamId: opened.streamId }) as { reused: boolean };
    expect(second.reused).toBe(true);
    expect(h.stills).toBe(1);

    h.now.value += DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS + 1;
    const third = await h.dispatch("plugin.desktop_stream.screenshot", { instanceId: "i1", streamId: opened.streamId }) as { reused: boolean };
    expect(third.reused).toBe(false);
    expect(h.stills).toBe(2);
  });

  it("stops capturing when the stream closes", async () => {
    const h = harness();
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };
    await h.dispatch("plugin.desktop_stream.close", { instanceId: "i1", streamId: opened.streamId });
    expect(h.source.stopped).toBe(true);
    await expect(h.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId: opened.streamId }))
      .rejects.toMatchObject({ code: "stream-not-found" });
  });

  it("never opens the legacy RFB tunnel to produce the picture", async () => {
    const hostOpens: string[] = [];
    const boot = await bootXacpxKernel({
      dbPath: ":memory:",
      stateDir: rootDir(),
      channels: [],
      runtime: { createEngine: () => mockEngine() },
      desktop: {
        host: {
          open: (instanceId: string) => {
            hostOpens.push(instanceId);
            return { streamId: "rfb-legacy", wsPath: "/desktop/rfb-legacy", expiresAt: Date.now() + 60_000, security: "none" as const };
          },
          close: async () => {},
        },
      },
      desktopStream: {
        platform: "linux",
        env: { DISPLAY: ":0" },
        probeEncoder: async () => ({ present: true, version: "6.1.1" }),
        startCapture: () => manualSource().source,
        captureStill: async () => jpeg(1_024),
        requireLease: false,
      },
    });
    open.add(boot);

    const opened = await boot.rpc.dispatch("plugin.desktop_stream.open", { instanceId: boot.instanceId }) as {
      mode: string;
      codec: string;
    };
    expect(opened.mode).toBe("encoded");
    expect(opened.codec).toBe("image/jpeg");
    // The desktop picture comes from the encoder; the RFB host is never dialled.
    expect(hostOpens).toEqual([]);
  });

  it("is gone when the plugin is disabled", async () => {
    const boot = await bootXacpxKernel({
      dbPath: ":memory:",
      stateDir: rootDir(),
      channels: [],
      runtime: { createEngine: () => mockEngine() },
      desktopStream: {
        platform: "linux",
        env: { DISPLAY: ":0" },
        probeEncoder: async () => ({ present: true, version: "6.1.1" }),
        startCapture: () => manualSource().source,
        captureStill: async () => jpeg(1_024),
        requireLease: false,
      },
    });
    open.add(boot);
    const status = await boot.rpc.dispatch("plugin.desktop_stream.status", { instanceId: boot.instanceId }) as { available: boolean };
    expect(status.available).toBe(true);

    await boot.plugins.set("plugin-desktop-stream", false);
    await expect(boot.rpc.dispatch("plugin.desktop_stream.status", { instanceId: boot.instanceId }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
  });
});
