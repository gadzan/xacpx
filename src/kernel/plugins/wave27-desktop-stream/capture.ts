import { execFile, spawn } from "node:child_process";

import { DESKTOP_STREAM_HARD_CAPS, type DesktopStreamProfile } from "./ids.js";
import { desktopStreamStillProfile } from "./profile.js";

/**
 * Host-side capture. The encoder is the machine's own ffmpeg: it reads the local
 * display, scales to the profile's long edge, caps the frame rate and quantises
 * to MJPEG, so what leaves the machine is already encoded instead of a raw RFB
 * framebuffer.
 *
 * Every argv element is built here from a clamped number or a validated display
 * name; no caller-supplied string reaches the command line and no shell is used.
 */

export type CaptureBackend = "x11grab" | "gdigrab";

export interface CaptureSupport {
  supported: boolean;
  platform: NodeJS.Platform;
  backend?: CaptureBackend;
  reason?: string;
}

export interface CaptureCommand {
  file: "ffmpeg";
  args: string[];
}

const DISPLAY_RE = /^[A-Za-z0-9._:-]{1,120}$/;

/**
 * Which platforms can capture today. macOS is called out as unsupported rather
 * than silently degraded: ScreenCaptureKit is a native API with its own
 * permission flow, and the legacy RFB path is still the answer there.
 */
export function desktopCaptureSupport(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): CaptureSupport {
  if (platform === "linux") {
    const display = env.DISPLAY?.trim();
    if (display && DISPLAY_RE.test(display)) {
      return { supported: true, platform, backend: "x11grab" };
    }
    if (env.WAYLAND_DISPLAY?.trim()) {
      return {
        supported: false,
        platform,
        reason: "Wayland capture needs a desktop portal; run the X11 session (DISPLAY) or use the legacy RFB path",
      };
    }
    return { supported: false, platform, reason: "no X display to capture (DISPLAY is unset)" };
  }
  if (platform === "win32") {
    return { supported: true, platform, backend: "gdigrab" };
  }
  if (platform === "darwin") {
    return {
      supported: false,
      platform,
      reason: "macOS capture needs ScreenCaptureKit; the legacy RFB path stays available there",
    };
  }
  return { supported: false, platform, reason: `screen capture is not implemented on ${platform}` };
}

function scaleFilter(maxEdge: number): string {
  return `scale=w='min(iw,${maxEdge})':h=-2:flags=fast_bilinear`;
}

function captureInput(support: CaptureSupport, env: NodeJS.ProcessEnv): string[] {
  if (support.backend === "x11grab") {
    const display = env.DISPLAY?.trim() ?? "";
    if (!DISPLAY_RE.test(display)) throw new Error("no capturable X display");
    return ["-f", "x11grab", "-i", display];
  }
  if (support.backend === "gdigrab") return ["-f", "gdigrab", "-i", "desktop"];
  throw new Error("no capture backend for this platform");
}

/** Live MJPEG on stdout, one JPEG per frame, capped by profile and rate. */
export function buildMjpegCaptureArgs(
  support: CaptureSupport,
  profile: DesktopStreamProfile,
  env: NodeJS.ProcessEnv = process.env,
): CaptureCommand {
  if (!support.supported) throw new Error(support.reason ?? "capture is not supported on this platform");
  return {
    file: "ffmpeg",
    args: [
      "-hide_banner",
      "-loglevel", "error",
      "-nostdin",
      ...captureInput(support, env),
      "-r", String(profile.maxFps),
      "-vf", scaleFilter(profile.maxEdge),
      "-c:v", "mjpeg",
      "-q:v", String(profile.jpegQuality),
      "-f", "mjpeg",
      "pipe:1",
    ],
  };
}

/** One still frame for the degraded path. */
export function buildStillCaptureArgs(
  support: CaptureSupport,
  profile: DesktopStreamProfile,
  env: NodeJS.ProcessEnv = process.env,
): CaptureCommand {
  const still = desktopStreamStillProfile(profile);
  if (!support.supported) throw new Error(support.reason ?? "capture is not supported on this platform");
  return {
    file: "ffmpeg",
    args: [
      "-hide_banner",
      "-loglevel", "error",
      "-nostdin",
      ...captureInput(support, env),
      "-frames:v", "1",
      "-vf", scaleFilter(still.maxEdge),
      "-c:v", "mjpeg",
      "-q:v", String(still.jpegQuality),
      "-f", "image2pipe",
      "pipe:1",
    ],
  };
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/** Split an MJPEG byte stream into complete JPEG frames, keeping the partial tail. */
export function splitMjpegFrames(buffer: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let cursor = 0;
  for (;;) {
    const start = buffer.indexOf(SOI, cursor);
    if (start === -1) return { frames, rest: buffer.subarray(buffer.length) };
    const end = buffer.indexOf(EOI, start + 2);
    if (end === -1) return { frames, rest: buffer.subarray(start) };
    frames.push(buffer.subarray(start, end + 2));
    cursor = end + 2;
  }
}

export interface FrameSource {
  next(): Promise<Buffer>;
  stop(): void;
}

export type StartCapture = (command: CaptureCommand) => FrameSource;

export type RefitFrame = (frame: Buffer, budgetBytes: number) => Promise<Buffer | null>;

/**
 * Live H.264 on stdout for the peer-to-peer video track: Annex-B access units,
 * capped by the same profile numbers (bitrate, frame rate, long edge) the
 * JPEG path uses, so the default picture cannot outgrow the relay tier.
 */
export function buildH264CaptureArgs(
  support: CaptureSupport,
  profile: DesktopStreamProfile,
  env: NodeJS.ProcessEnv = process.env,
): CaptureCommand {
  if (!support.supported) throw new Error(support.reason ?? "capture is not supported on this platform");
  const bitrate = `${Math.round(profile.maxBitrateKbps)}k`;
  return {
    file: "ffmpeg",
    args: [
      "-hide_banner",
      "-loglevel", "error",
      "-nostdin",
      ...captureInput(support, env),
      "-r", String(profile.maxFps),
      // x264 needs even dimensions; a raw width from `min()` can be odd.
      "-vf", `scale=w='trunc(min(iw,${profile.maxEdge})/2)*2':h=-2:flags=fast_bilinear`,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-tune", "zerolatency",
      "-profile:v", "baseline",
      "-pix_fmt", "yuv420p",
      // A receiver that joins mid-stream needs the parameter sets in band.
      "-x264-params", "repeat-headers=1",
      "-b:v", bitrate,
      "-maxrate", bitrate,
      "-bufsize", `${Math.round(profile.maxBitrateKbps * 2)}k`,
      "-g", String(Math.max(1, profile.maxFps * 2)),
      "-f", "h264",
      "pipe:1",
    ],
  };
}

/**
 * Split an Annex-B byte stream into whole access units (one picture each),
 * keeping the incomplete tail.
 *
 * A new access unit starts at a VCL NAL whose `first_mb_in_slice` is 0 — the
 * first ue(v) of a slice header, which encodes as a leading 1 bit — or at any
 * non-VCL NAL (AUD / SPS / PPS / SEI) that follows a picture.
 */
export function splitH264AccessUnits(buffer: Buffer): { units: Buffer[]; rest: Buffer } {
  const starts: number[] = [];
  for (let index = 0; index + 2 < buffer.length; index += 1) {
    if (buffer[index] !== 0 || buffer[index + 1] !== 0) continue;
    if (buffer[index + 2] === 1) {
      starts.push(index);
      index += 2;
    } else if (buffer[index + 2] === 0 && index + 3 < buffer.length && buffer[index + 3] === 1) {
      starts.push(index);
      index += 3;
    }
  }
  if (starts.length === 0) return { units: [], rest: buffer };

  const units: Buffer[] = [];
  // Byte offset where the access unit still being assembled begins.
  let unitStart = starts[0]!;
  let hasPicture = false;
  // The final NAL may still be truncated, but its header is enough to mark the
  // boundary that completes the previous access unit.
  for (let n = 0; n < starts.length; n += 1) {
    const nal = buffer.subarray(starts[n]!, starts[n + 1] ?? buffer.length);
    const offset = startCodeLength(nal);
    const header = nal[offset];
    if (header === undefined) break;
    const type = header & 0x1f;
    const isPicture = type === 1 || type === 5;
    // first_mb_in_slice is ue(v): 0 is the single bit `1`, so a set MSB starts
    // a new picture; anything else continues the current one.
    const firstSlice = isPicture && (nal[offset + 1] ?? 0) >= 0x80;
    if (hasPicture && (!isPicture || firstSlice)) {
      units.push(buffer.subarray(unitStart, starts[n]!));
      unitStart = starts[n]!;
      hasPicture = false;
    }
    if (isPicture) hasPicture = true;
  }
  return { units, rest: buffer.subarray(unitStart) };
}

function startCodeLength(nal: Buffer): number {
  return nal.length > 3 && nal[2] === 0 ? 4 : 3;
}

/** ffmpeg argv for one re-encode of a single JPEG frame: shrink to 3/4 per edge, quality +4. */
export function buildRefitArgs(frame: Buffer, budgetBytes: number, profile: DesktopStreamProfile): CaptureCommand {
  void frame;
  void budgetBytes;
  const quality = Math.min(31, profile.jpegQuality + 4);
  return {
    file: "ffmpeg",
    args: [
      "-hide_banner",
      "-loglevel", "error",
      "-nostdin",
      "-f", "image2pipe",
      "-i", "pipe:0",
      "-vf", "scale=w='trunc(iw*3/4/2)*2':h='trunc(ih*3/4/2)*2':flags=fast_bilinear",
      "-frames:v", "1",
      "-c:v", "mjpeg",
      "-q:v", String(quality),
      "-f", "image2pipe",
      "pipe:1",
    ],
  };
}

/** Re-encode one oversize JPEG via ffmpeg (image2pipe in, one frame out). No shell. */
export function refitFrameWithFfmpeg(profile: DesktopStreamProfile): RefitFrame {
  return async (frame, budgetBytes) => {
  const command = buildRefitArgs(frame, budgetBytes, profile);
  return new Promise<Buffer | null>((resolve) => {
    let settled = false;
    const done = (value: Buffer | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn(command.file, command.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, shell: false });
    } catch {
      return done(null);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > budgetBytes) {
        child.kill("SIGKILL");
        done(null);
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", () => done(null));
    child.on("close", (code) => {
      if (code !== 0 || chunks.length === 0) return done(null);
      done(Buffer.concat(chunks));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(frame);
  });
  };
}

/** Longest a viewer waits for the next encoded frame before it is told to retry. */
export const FRAME_WAIT_MS = 4_000;

export const startFfmpegCapture: StartCapture = (command) => startStreamCapture(command, splitMjpegFrames);

/** Same stdout pump, framing Annex-B access units instead of JPEGs. */
export const startFfmpegH264Capture: StartCapture = (command) => startStreamCapture(command, splitH264AccessUnits);

function startStreamCapture(
  command: CaptureCommand,
  split: (buffer: Buffer) => { frames: Buffer[]; rest: Buffer } | { units: Buffer[]; rest: Buffer },
): FrameSource {
  const child = spawn(command.file, command.args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, shell: false });
  const queue: Buffer[] = [];
  const waiters: Array<{ resolve: (frame: Buffer) => void; reject: (error: Error) => void }> = [];
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let failure: Error | null = null;
  let stopped = false;

  const settleWaiters = (error: Error) => {
    while (waiters.length) waiters.shift()!.reject(error);
  };
  const deliver = (frame: Buffer) => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(frame);
    else if (queue.length < 4) queue.push(frame);
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    const splitResult = split(buffer);
    buffer = Buffer.from(splitResult.rest);
    for (const frame of "frames" in splitResult ? splitResult.frames : splitResult.units) deliver(frame);
  });
  child.on("error", (error) => {
    failure = error instanceof Error ? error : new Error(String(error));
    settleWaiters(failure);
  });
  child.on("close", () => {
    failure ??= new Error("capture process exited");
    settleWaiters(failure);
  });

  return {
    next(): Promise<Buffer> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      if (failure) return Promise.reject(failure);
      if (stopped) return Promise.reject(new Error("capture stopped"));
      return new Promise<Buffer>((resolve, reject) => {
        const entry = {
          resolve: (frame: Buffer) => { clearTimeout(timer); resolve(frame); },
          reject: (error: Error) => { clearTimeout(timer); reject(error); },
        };
        const timer = setTimeout(() => {
          const index = waiters.indexOf(entry);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error("capture timed out"));
        }, FRAME_WAIT_MS);
        waiters.push(entry);
      });
    },
    stop(): void {
      stopped = true;
      settleWaiters(new Error("capture stopped"));
      child.kill("SIGKILL");
    },
  };
};

export interface RunCommandResult {
  code: number;
  stdout: string;
}

export type RunCommand = (file: string, args: string[]) => Promise<RunCommandResult>;

const runExecFile: RunCommand = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true, shell: false }, (error, stdout) => {
      if (error) reject(error);
      else resolve({ code: 0, stdout: String(stdout) });
    });
  });

export interface EncoderInfo {
  present: boolean;
  version?: string;
  error?: string;
}

export type EncoderProbe = () => Promise<EncoderInfo>;

/** `ffmpeg -version` once a minute; a missing encoder is a capability answer, not a crash. */
export function createEncoderProbe(run: RunCommand = runExecFile, ttlMs = 60_000): EncoderProbe {
  let cached: { at: number; info: EncoderInfo } | null = null;
  return async () => {
    const now = Date.now();
    if (cached && now - cached.at < ttlMs) return cached.info;
    let info: EncoderInfo;
    try {
      const result = await run("ffmpeg", ["-hide_banner", "-version"]);
      const version = /^ffmpeg version (\S+)/m.exec(result.stdout)?.[1];
      info = { present: true, ...(version ? { version } : {}) };
    } catch (error) {
      info = { present: false, error: error instanceof Error ? error.message : String(error) };
    }
    cached = { at: now, info };
    return info;
  };
}

export type StillCapture = (support: CaptureSupport, profile: DesktopStreamProfile) => Promise<Buffer>;

/** One JPEG, hard-capped so a huge still can never become the bandwidth story. */
export const captureStillWithFfmpeg: StillCapture = (support, profile) =>
  new Promise((resolve, reject) => {
    const command = buildStillCaptureArgs(support, profile);
    const child = spawn(command.file, command.args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, shell: false });
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(error);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > DESKTOP_STREAM_HARD_CAPS.maxFrameBytes) {
        fail(new Error("still frame exceeded the frame budget"));
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", fail);
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0 || chunks.length === 0) {
        fail(new Error(`still capture exited with code ${code ?? "null"}`));
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });
