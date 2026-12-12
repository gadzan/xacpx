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
  buildH264CaptureArgs,
  buildMjpegCaptureArgs,
  desktopCaptureSupport,
  splitH264AccessUnits,
  splitMjpegFrames,
  type CaptureCommand,
  type FrameSource,
} from "../../../src/kernel/plugins/wave27-desktop-stream/capture.js";
import type {
  DesktopSignalCandidate,
  DesktopSignalDescription,
  DesktopVideoPeer,
} from "../../../src/kernel/plugins/wave27-desktop-stream/webrtc-host.js";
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
  let failure: Error | null = null;
  const source: FrameSource = {
    next: () => {
      const queued = pending.shift();
      if (queued) return Promise.resolve(queued);
      if (failure) return Promise.reject(failure);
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
    /** Fail every pending/future read, like the real source on exit/timeout. Does not stop(). */
    fail(error: Error) {
      failure = error;
      while (waiters.length) waiters.shift()!.reject(error);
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
  videoCommands: CaptureCommand[];
  videoSource: ReturnType<typeof manualSource>;
  peer: ReturnType<typeof fakePeer> | null;
  /** Poll one JPEG frame; the fallback encoder starts on the first poll. */
  frame: (streamId: string) => Promise<unknown>;
}

/** An Annex-B access unit: SPS + PPS + one IDR slice. */
function h264AccessUnit(): Buffer {
  return Buffer.concat([
    Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f]),
    Buffer.from([0, 0, 0, 1, 0x68, 0xce, 0x06, 0xe2]),
    Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84, 0x21]),
  ]);
}

/** A connection stand-in: no sockets, no ICE, no network. */
function fakePeer() {
  const record = {
    remote: [] as DesktopSignalDescription[],
    local: [] as DesktopSignalDescription[],
    candidates: [] as DesktopSignalCandidate[],
    rtpPackets: 0,
    closed: false,
  };
  let listener: ((candidate: DesktopSignalCandidate | null) => void) | null = null;
  const peer: DesktopVideoPeer = {
    addTrack(track) {
      track.onReceiveRtp.subscribe(() => { record.rtpPackets += 1; });
      return 4_242;
    },
    async setRemoteDescription(description) { record.remote.push(description); },
    async createAnswer() { return { type: "answer" as const, sdp: "v=0\r\na=setup:active\r\n" }; },
    async setLocalDescription(description) {
      record.local.push(description);
      listener?.({ candidate: "candidate:1 1 udp 2122260223 10.0.0.5 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 });
      listener?.(null);
    },
    async addIceCandidate(candidate) { record.candidates.push(candidate); },
    async close() { record.closed = true; },
    onIceCandidate(next) { listener = next; },
    iceGatheringState() { return record.local.length ? "complete" : "gathering"; },
  };
  return { peer, record };
}

function harness(options: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  encoderPresent?: boolean;
  stills?: Buffer;
  refitFrame?: (frame: Buffer, budgetBytes: number) => Promise<Buffer | null>;
  peer?: ReturnType<typeof fakePeer>;
  peers?: Array<ReturnType<typeof fakePeer>>;
  videoCaptureFails?: boolean;
  /** Fail this many H.264 captures before one succeeds. */
  videoCaptureFailures?: number;
} = {}): Harness {
  const manager = new PluginStorageManager({ rootDir: rootDir() });
  const registry = new RpcRegistry();
  const commands: CaptureCommand[] = [];
  const videoCommands: CaptureCommand[] = [];
  const source = manualSource();
  const videoSource = manualSource();
  let videoFailuresLeft = options.videoCaptureFailures ?? (options.videoCaptureFails ? Number.POSITIVE_INFINITY : 0);
  const peers = [...(options.peers ?? [])];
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
    ...(options.peer || peers.length ? { createPeer: () => (peers.shift() ?? options.peer)!.peer } : {}),
    startVideoCapture: (command) => {
      videoCommands.push(command);
      if (videoFailuresLeft-- > 0) throw new Error("ffmpeg has no libx264");
      return videoSource.source;
    },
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
    async frame(streamId: string) {
      try {
        return await registry.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId });
      } catch {
        // First poll starts the fallback encoder, so the pushed frame arrives
        // on the next tick instead.
        await tick();
        return registry.dispatch("plugin.desktop_stream.frame", { instanceId: "i1", streamId });
      }
    },
    videoCommands,
    videoSource,
    peer: options.peer ?? null,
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
    const a = await h.frame(opened.streamId) as {
      dataBase64: string;
      reused: boolean;
      bytes: number;
    };
    expect(a.reused).toBe(false);
    expect(a.dataBase64.length).toBeGreaterThan(0);
    const b = await h.frame(opened.streamId) as {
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
    expect(status.transports).toEqual(["webrtc", "direct", "relay", "screenshots"]);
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
    // Opening starts nothing: video is negotiated on the first offer and the
    // MJPEG fallback encoder only runs once a viewer reads its frames.
    expect(h.commands).toHaveLength(0);
    expect(h.videoCommands).toHaveLength(0);

    h.source.push(jpeg(4_096, 0x61));
    await tick();
    const frame = await h.frame(opened.streamId) as { dataBase64: string };
    expect(frame.dataBase64.length).toBeGreaterThan(0);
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
    const frame = await h.frame(opened.streamId) as {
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
    // The fallback encoder runs only once a frame is actually read.
    h.source.push(jpeg(2_048, 0x63));
    await tick();
    await h.frame(opened.streamId);
    expect(h.commands).toHaveLength(1);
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

describe("peer-to-peer desktop video", () => {
  const offer = { kind: "offer" as const, payload: { type: "offer" as const, sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" } };

  it("answers a viewer offer, returns host candidates and sends media on the track", async () => {
    const peer = fakePeer();
    const h = harness({ peer });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      video: { available: boolean; codec: string };
    };
    expect(opened.video).toEqual({ available: true, codec: "video/H264" });

    const answered = await h.dispatch("plugin.desktop_stream.signal", {
      instanceId: "i1",
      streamId: opened.streamId,
      signal: offer,
    }) as { ok: true; signals: Array<{ kind: string; payload: unknown }> };

    expect(peer.record.remote).toEqual([offer.payload]);
    expect(peer.record.local).toHaveLength(1);
    expect(answered.signals[0]).toEqual({ kind: "answer", payload: { type: "answer", sdp: "v=0\r\na=setup:active\r\n" } });
    expect(answered.signals.some((entry) => entry.kind === "candidate")).toBe(true);
    // Signaling stays small JSON: no frame bytes ride along.
    expect(JSON.stringify(answered).length).toBeLessThan(2_000);

    await h.dispatch("plugin.desktop_stream.signal", {
      instanceId: "i1",
      streamId: opened.streamId,
      signal: { kind: "candidate", payload: { candidate: "candidate:2 1 udp 1 10.0.0.9 6000 typ host", sdpMid: "0", sdpMLineIndex: 0 } },
    });
    expect(peer.record.candidates).toHaveLength(1);

    // The default picture is H.264 at the relay tier, not an MJPEG frame.
    expect(h.videoCommands).toHaveLength(1);
    const args = h.videoCommands[0]!.args.join(" ");
    expect(args).toContain("libx264");
    expect(args).toContain("-b:v 1500k");
    expect(args).toContain("-r 15");
    expect(args).toContain("min(iw,1280)");
    expect(args).not.toContain("mjpeg");

    h.videoSource.push(h264AccessUnit());
    await tick();
    await tick();
    expect(peer.record.rtpPackets).toBeGreaterThan(0);
  });

  it("never runs the MJPEG fallback encoder once video is carrying the picture", async () => {
    const peer = fakePeer();
    const h = harness({ peer });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };

    // A viewer that polls frames first brings the fallback encoder up.
    h.source.push(jpeg(2_048, 0x62));
    await tick();
    await h.frame(opened.streamId);
    expect(h.commands).toHaveLength(1);
    expect(h.source.stopped).toBe(false);

    await h.dispatch("plugin.desktop_stream.signal", { instanceId: "i1", streamId: opened.streamId, signal: offer });
    await tick();

    // Negotiated: the fallback encoder is stopped, not left encoding unseen.
    expect(h.source.stopped).toBe(true);
    expect(h.commands).toHaveLength(1);
    h.videoSource.push(h264AccessUnit());
    await tick();
    await tick();
    expect(peer.record.rtpPackets).toBeGreaterThan(0);
  });

  it("retries video on the next open after one failed negotiation", async () => {
    const first = fakePeer();
    const second = fakePeer();
    const h = harness({ peers: [first, second], videoCaptureFailures: 1 });
    await acquireLease(h);

    const failedOpen = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string; video: { available: boolean } };
    expect(failedOpen.video.available).toBe(true);
    await expect(h.dispatch("plugin.desktop_stream.signal", { instanceId: "i1", streamId: failedOpen.streamId, signal: offer }))
      .rejects.toMatchObject({ code: "stream-peer-unavailable" });
    expect(h.commands).toHaveLength(1);

    // A transient failure must not disable video for everyone: the next open
    // still advertises it and negotiates it.
    const retried = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as {
      streamId: string;
      video: { available: boolean; codec: string };
    };
    expect(retried.video).toEqual({ available: true, codec: "video/H264" });
    const answered = await h.dispatch("plugin.desktop_stream.signal", { instanceId: "i1", streamId: retried.streamId, signal: offer }) as {
      signals: Array<{ kind: string }>;
    };
    expect(answered.signals.some((entry) => entry.kind === "answer")).toBe(true);
    expect(h.videoCommands).toHaveLength(2);
    expect(second.record.local).toHaveLength(1);
  });

  it("keeps the JPEG picture when the video path cannot start", async () => {
    const h = harness({ peer: fakePeer(), videoCaptureFails: true });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };

    await expect(h.dispatch("plugin.desktop_stream.signal", { instanceId: "i1", streamId: opened.streamId, signal: offer }))
      .rejects.toMatchObject({ code: "stream-peer-unavailable" });

    // The fallback picture still works, and its encoder started with the failure.
    expect(h.commands).toHaveLength(1);
    h.source.push(jpeg(4_096, 0x60));
    await tick();
    const frame = await h.frame(opened.streamId) as { dataBase64: string };
    expect(frame.dataBase64.length).toBeGreaterThan(0);

    // One failed negotiation is this stream's state only: status still offers
    // video, so the next open tries it again instead of staying on JPEG.
    const status = await h.dispatch("plugin.desktop_stream.status", { instanceId: "i1" }) as {
      video: { available: boolean; codec: string };
    };
    expect(status.video).toEqual({ available: true, codec: "video/H264" });
  });

  it("stops the encoder and the connection when the stream closes", async () => {
    const peer = fakePeer();
    const h = harness({ peer });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };
    await h.dispatch("plugin.desktop_stream.signal", { instanceId: "i1", streamId: opened.streamId, signal: offer });
    await h.dispatch("plugin.desktop_stream.close", { instanceId: "i1", streamId: opened.streamId });
    await tick();
    expect(peer.record.closed).toBe(true);
    expect(h.videoSource.stopped).toBe(true);
  });

  it("closes the peer when the capture source fails after going live", async () => {
    const peer = fakePeer();
    const h = harness({ peer });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };
    await h.dispatch("plugin.desktop_stream.signal", { instanceId: "i1", streamId: opened.streamId, signal: offer });
    h.videoSource.push(h264AccessUnit());
    await tick();
    await tick();
    expect(peer.record.rtpPackets).toBeGreaterThan(0);
    expect(peer.record.closed).toBe(false);

    // The capture dies after the picture went live: the peer must be torn
    // down so the browser side reaches its disconnected state, instead of
    // holding a healthy connection over a permanently frozen picture.
    h.videoSource.fail(new Error("capture process exited"));
    await tick();
    await tick();
    await tick();
    expect(peer.record.closed).toBe(true);
    expect(h.videoSource.stopped).toBe(true);

    // The viewer's later explicit close stays a harmless no-op.
    await h.dispatch("plugin.desktop_stream.close", { instanceId: "i1", streamId: opened.streamId });
    await tick();
    expect(peer.record.closed).toBe(true);
  });

  it("refuses a payload too large to be signaling", async () => {
    const h = harness({ peer: fakePeer() });
    await acquireLease(h);
    const opened = await h.dispatch("plugin.desktop_stream.open", { instanceId: "i1" }) as { streamId: string };
    await expect(h.dispatch("plugin.desktop_stream.signal", {
      instanceId: "i1",
      streamId: opened.streamId,
      signal: { kind: "candidate", payload: { candidate: "x".repeat(5_000) } },
    })).rejects.toThrow();
  });

  it("splits an Annex-B stream into whole access units and keeps the unfinished tail", () => {
    const first = h264AccessUnit();
    const second = Buffer.from([0, 0, 0, 1, 0x41, 0x9a, 0x11, 0x22]);
    const third = Buffer.from([0, 0, 0, 1, 0x41, 0x9a, 0x33, 0x44]);
    const tail = Buffer.from([0, 0, 0, 1, 0x41, 0x9a, 0x55]);
    const { units, rest } = splitH264AccessUnits(Buffer.concat([first, second, third, tail]));
    expect(units).toEqual([first, second, third]);
    expect(rest).toEqual(tail);
  });

  it("builds an H.264 capture command that never asks for MJPEG or an RFB tunnel", () => {
    const support = desktopCaptureSupport("linux", { DISPLAY: ":0" });
    const command = buildH264CaptureArgs(support, desktopStreamProfile(), { DISPLAY: ":0" });
    expect(command.file).toBe("ffmpeg");
    expect(command.args).toContain("libx264");
    expect(command.args.join(" ")).not.toContain("mjpeg");
    expect(command.args.join(" ")).not.toContain("vnc");
    expect(command.args[command.args.indexOf("-b:v") + 1]).toBe("1500k");
    expect(command.args[command.args.indexOf("-r") + 1]).toBe("15");
  });
});
