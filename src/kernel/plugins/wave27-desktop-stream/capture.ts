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

export const startFfmpegCapture: StartCapture = (command) => {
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
    const split = splitMjpegFrames(buffer);
    buffer = Buffer.from(split.rest);
    for (const frame of split.frames) deliver(frame);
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
