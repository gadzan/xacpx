import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { TerminalService, TerminalSessionInfo } from "../../ports/terminal-service.js";
import type { KernelPlugin } from "../shared.js";
import { assertLocalInstance } from "../shared.js";
import { boundedUtf8, instanceOf, type Wave4PluginOptions } from "./shared.js";

export interface TerminalSessionPluginOptions extends Wave4PluginOptions {
  terminalService: () => TerminalService | undefined;
}

const DEFAULT_REPLAY_BYTES = 256 * 1024;
const MAX_REPLAY_BYTES = 1024 * 1024;
const MAX_VIEWERS = 200;

const sessionItem = s.object({
  id: s.string().min(1).max(200),
  sessionId: s.string().min(1).max(200),
  terminalId: s.string().min(1).max(200),
  cwd: s.string().max(4096),
  alive: s.boolean(),
  viewerCount: s.number().int().min(0),
  controllerId: s.string().max(200).optional(),
  bufferBytes: s.number().int().min(0),
  threadId: s.string().max(200).optional(),
  createdAt: s.string().max(64).optional(),
});

const listRpc = defineRpc(
  "plugin.terminal.sessions",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200).optional(),
  }),
  s.object({ sessions: s.array(sessionItem).max(200) }),
);

const attachRpc = defineRpc(
  "plugin.terminal.attach",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    viewerId: s.string().min(1).max(200),
    takeover: s.boolean().optional(),
    maxBytes: s.number().int().min(1).max(MAX_REPLAY_BYTES).optional(),
  }),
  s.object({
    sessionId: s.string().min(1).max(200),
    terminalId: s.string().min(1).max(200),
    buffer: s.string(),
    replay: s.string(),
    lastSeq: s.number().int().min(-1),
    truncated: s.boolean(),
    viewerId: s.string().max(200),
    viewers: s.array(s.string().max(200)).max(MAX_VIEWERS),
    viewerCount: s.number().int().min(0),
    controllerId: s.string().max(200).optional(),
    canWrite: s.boolean(),
  }),
);

const replayRpc = defineRpc(
  "plugin.terminal.replay",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    maxBytes: s.number().int().min(1).max(MAX_REPLAY_BYTES).optional(),
  }),
  s.object({
    sessionId: s.string().min(1).max(200),
    buffer: s.string(),
    truncated: s.boolean(),
    bufferBytes: s.number().int().min(0),
    lastSeq: s.number().int().min(-1),
  }),
);

const takeoverRpc = defineRpc(
  "plugin.terminal.takeover",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    viewerId: s.string().min(1).max(200),
  }),
  s.object({
    sessionId: s.string().min(1).max(200),
    controllerId: s.string().min(1).max(200),
    previousControllerId: s.string().max(200).optional(),
    viewers: s.array(s.string().max(200)).max(MAX_VIEWERS),
    viewerCount: s.number().int().min(0),
    canWrite: s.boolean(),
  }),
);

const detachRpc = defineRpc(
  "plugin.terminal.detach",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    viewerId: s.string().min(1).max(200),
  }),
  s.object({
    sessionId: s.string().min(1).max(200),
    viewerId: s.string().max(200),
    detached: s.boolean(),
    viewers: s.array(s.string().max(200)).max(MAX_VIEWERS),
    viewerCount: s.number().int().min(0),
    controllerId: s.string().max(200).optional(),
  }),
);

const closeIfUnwatchedRpc = defineRpc(
  "plugin.terminal.closeIfUnwatched",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    viewerId: s.string().min(1).max(200).optional(),
  }),
  s.object({
    sessionId: s.string().min(1).max(200),
    viewerId: s.string().max(200).optional(),
    detached: s.boolean(),
    viewers: s.array(s.string().max(200)).max(MAX_VIEWERS),
    viewerCount: s.number().int().min(0),
    controllerId: s.string().max(200).optional(),
    closed: s.boolean(),
    outcome: s.enum("closed", "still-watched", "absent", "close-failed"),
    error: s.string().max(1000).optional(),
  }),
);

const writeRpc = defineRpc(
  "plugin.terminal.write",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    viewerId: s.string().min(1).max(200),
    dataBase64: s.string().max(1_000_000),
  }),
  s.object({ ok: s.boolean(), sessionId: s.string().max(200), viewerId: s.string().max(200) }),
);

const resizeRpc = defineRpc(
  "plugin.terminal.resize",
  "terminal",
  s.object({
    instanceId: s.string().min(1).max(200),
    sessionId: s.string().min(1).max(200).optional(),
    terminalId: s.string().min(1).max(200).optional(),
    viewerId: s.string().min(1).max(200),
    cols: s.number().int().min(1).max(1000),
    rows: s.number().int().min(1).max(500),
  }),
  s.object({ ok: s.boolean(), sessionId: s.string().max(200), viewerId: s.string().max(200) }),
);

interface ViewerState {
  viewers: Set<string>;
  controllerId?: string;
}

function sessionIdOf(input: { sessionId?: string; terminalId?: string }): string {
  const value = input.sessionId ?? input.terminalId;
  if (!value) throw new RpcError("invalid-session", "sessionId or terminalId is required");
  return value;
}

export const terminalSessionPlugin: KernelPlugin<TerminalSessionPluginOptions> = (ctx, options) => {
  const viewers = new Map<string, ViewerState>();

  const service = (): TerminalService => {
    const value = options.terminalService();
    if (!value) throw new RpcError("terminal-unavailable", "terminal support is not configured for this kernel");
    return value;
  };

  const viewerState = (sessionId: string): ViewerState => {
    let state = viewers.get(sessionId);
    if (!state) {
      state = { viewers: new Set() };
      viewers.set(sessionId, state);
    }
    return state;
  };

  const snapshot = (sessionId: string): { state: ViewerState; controllerId?: string; viewerCount: number } => {
    const state = viewerState(sessionId);
    if (state.controllerId && !state.viewers.has(state.controllerId)) state.controllerId = undefined;
    return {
      state,
      ...(state.controllerId ? { controllerId: state.controllerId } : {}),
      viewerCount: state.viewers.size,
    };
  };

  const addViewer = (state: ViewerState, viewerId: string): void => {
    if (state.viewers.has(viewerId)) return;
    if (state.viewers.size >= MAX_VIEWERS) {
      const victim = [...state.viewers].find((id) => id !== state.controllerId)
        ?? state.viewers.values().next().value;
      if (victim) state.viewers.delete(victim);
    }
    state.viewers.add(viewerId);
  };

  const requireController = (state: ViewerState, viewerId: string): void => {
    if (!state.controllerId || viewerId !== state.controllerId) {
      throw new RpcError("not-controller", "only the terminal controller may input or resize");
    }
  };

  const ensureSession = (sessionId: string): void => {
    const live = liveSessions();
    if (live && !live.some((session) => session.terminalId === sessionId)) {
      throw new RpcError("unknown-session", "terminal session is not open");
    }
  };

  const attachReplay = (sessionId: string, maxBytes?: number): { buffer: string; lastSeq: number; truncated: boolean } => {
    let result;
    try {
      result = service().attach(sessionId);
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError("terminal-unavailable", error instanceof Error ? error.message : "terminal is unavailable");
    }
    if (!result.ok) throw new RpcError("unknown-session", "terminal session is not open");
    const bounded = boundedUtf8(result.buffer, maxBytes ?? DEFAULT_REPLAY_BYTES);
    return { buffer: bounded.text, lastSeq: result.lastSeq, truncated: bounded.truncated };
  };

  const liveSessions = (): TerminalSessionInfo[] | undefined => {
    try {
      return service().listSessions?.();
    } catch {
      return undefined;
    }
  };

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const live = liveSessions();
    let sessions: TerminalSessionInfo[];
    if (live) {
      const active = new Set(live.map((session) => session.terminalId));
      for (const sessionId of viewers.keys()) {
        if (!active.has(sessionId)) viewers.delete(sessionId);
      }
      sessions = live;
    } else {
      sessions = [...viewers.keys()].map((terminalId) => ({
        terminalId,
        cwd: "",
        alive: true,
        bufferBytes: 0,
        createdAt: new Date(0).toISOString(),
      }));
    }
    const filtered = sessions
      .filter((session) => !input.threadId || session.threadId === input.threadId)
      .slice(0, 200)
      .map((session) => {
        const state = snapshot(session.terminalId);
        return {
          id: session.terminalId,
          sessionId: session.terminalId,
          terminalId: session.terminalId,
          cwd: session.cwd,
          alive: session.alive,
          viewerCount: state.viewerCount,
          ...(state.controllerId ? { controllerId: state.controllerId } : {}),
          bufferBytes: session.bufferBytes,
          ...(session.threadId ? { threadId: session.threadId } : {}),
          createdAt: session.createdAt,
        };
      });
    return { sessions: filtered };
  });

  ctx.rpc.register(attachRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    const replay = attachReplay(sessionId, input.maxBytes);
    const state = viewerState(sessionId);
    addViewer(state, input.viewerId);
    if (input.takeover === true || !state.controllerId || !state.viewers.has(state.controllerId)) {
      state.controllerId = input.viewerId;
    }
    const current = snapshot(sessionId);
    return {
      sessionId,
      terminalId: sessionId,
      buffer: replay.buffer,
      replay: replay.buffer,
      lastSeq: replay.lastSeq,
      truncated: replay.truncated,
      viewerId: input.viewerId,
      viewers: [...current.state.viewers].sort(),
      viewerCount: current.viewerCount,
      ...(current.controllerId ? { controllerId: current.controllerId } : {}),
      canWrite: current.controllerId === input.viewerId,
    };
  });

  ctx.rpc.register(replayRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    const replay = attachReplay(sessionId, input.maxBytes);
    const info = liveSessions()?.find((session) => session.terminalId === sessionId);
    return {
      sessionId,
      buffer: replay.buffer,
      truncated: replay.truncated,
      bufferBytes: info?.bufferBytes ?? Buffer.byteLength(replay.buffer, "utf8"),
      lastSeq: replay.lastSeq,
    };
  });

  ctx.rpc.register(takeoverRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    // Validate the session without changing the replay owners first: a dead id must not
    // create a ghost controller.
    attachReplay(sessionId, 1024);
    const state = viewerState(sessionId);
    addViewer(state, input.viewerId);
    const previousControllerId = state.controllerId;
    state.controllerId = input.viewerId;
    const current = snapshot(sessionId);
    return {
      sessionId,
      controllerId: input.viewerId,
      ...(previousControllerId && previousControllerId !== input.viewerId ? { previousControllerId } : {}),
      viewers: [...current.state.viewers].sort(),
      viewerCount: current.viewerCount,
      canWrite: true,
    };
  });

  ctx.rpc.register(detachRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    const state = viewerState(sessionId);
    const detached = state.viewers.delete(input.viewerId);
    if (state.controllerId === input.viewerId) {
      state.controllerId = state.viewers.values().next().value;
    }
    const current = snapshot(sessionId);
    return {
      sessionId,
      viewerId: input.viewerId,
      detached,
      viewers: [...current.state.viewers].sort(),
      viewerCount: current.viewerCount,
      ...(current.controllerId ? { controllerId: current.controllerId } : {}),
    };
  });

  ctx.rpc.register(closeIfUnwatchedRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    const active = service();

    // This whole handler section is synchronous: detaching the caller, checking
    // whether anyone else is attached, and closing the PTY happen in one turn of
    // the event loop. Another device cannot attach between the check and close.
    let state = viewers.get(sessionId);
    let detached = false;
    if (input.viewerId !== undefined && state) {
      detached = state.viewers.delete(input.viewerId);
      if (state.controllerId === input.viewerId) {
        state.controllerId = state.viewers.values().next().value;
      }
    }
    if (state && state.viewers.size === 0) {
      viewers.delete(sessionId);
      state = undefined;
    }
    const remainingViewers = state ? [...state.viewers].sort() : [];
    const controllerId = state?.controllerId && state.viewers.has(state.controllerId)
      ? state.controllerId
      : undefined;
    const base = {
      sessionId,
      ...(input.viewerId !== undefined ? { viewerId: input.viewerId } : {}),
      detached,
      viewers: remainingViewers,
      viewerCount: remainingViewers.length,
      ...(controllerId ? { controllerId } : {}),
    };

    const live = liveSessions();
    if (live && !live.some((session) => session.terminalId === sessionId)) {
      viewers.delete(sessionId);
      return { ...base, closed: false, outcome: "absent" as const };
    }
    if (remainingViewers.length > 0) {
      return { ...base, closed: false, outcome: "still-watched" as const };
    }
    try {
      active.close(sessionId);
    } catch (error) {
      return {
        ...base,
        closed: false,
        outcome: "close-failed" as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return { ...base, closed: true, outcome: "closed" as const };
  });

  ctx.rpc.register(writeRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    ensureSession(sessionId);
    const state = viewerState(sessionId);
    requireController(state, input.viewerId);
    try {
      service().write(sessionId, Buffer.from(input.dataBase64, "base64").toString("utf8"));
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError("terminal-unavailable", error instanceof Error ? error.message : "terminal is unavailable");
    }
    return { ok: true, sessionId, viewerId: input.viewerId };
  });

  ctx.rpc.register(resizeRpc, async (input) => {
    assertLocalInstance(input.instanceId, instanceOf(options));
    const sessionId = sessionIdOf(input);
    ensureSession(sessionId);
    const state = viewerState(sessionId);
    requireController(state, input.viewerId);
    try {
      service().resize(sessionId, input.cols, input.rows);
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError("terminal-unavailable", error instanceof Error ? error.message : "terminal is unavailable");
    }
    return { ok: true, sessionId, viewerId: input.viewerId };
  });
};

terminalSessionPlugin.inject = ["rpc"];
