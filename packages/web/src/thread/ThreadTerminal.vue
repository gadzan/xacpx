<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Eraser,
  Keyboard,
  RotateCw,
  TerminalSquare,
  X,
} from "lucide-vue-next";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import { createTerminalAdapter, type TerminalAdapter } from "../lib/terminal-adapter";
import { createTerminalViewportController, type TerminalViewportController } from "../lib/terminal-viewport";
import { bindTerminalKeyboardInset } from "../lib/terminal-viewport-insets";
import { bindTerminalTouchScroll } from "../lib/terminal-touch";
import {
  releaseTerminalHandle,
  terminalAttach,
  terminalCloseIfUnwatched,
  terminalDetach,
  terminalResize,
  terminalSessions,
  terminalTakeover,
  terminalWrite,
  type TerminalCloseHandle,
  type TerminalReleaseResult,
} from "../lib/terminal-admin-api";
import PluginSlot from "./PluginSlot.vue";
import type { ThreadEngine, ThreadScope } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  active?: boolean;
  locale?: ThreadLocale | string;
}>(), { active: true });

const { t: i18nT } = useI18n();
const host = ref<HTMLDivElement | null>(null);
const status = ref<"idle" | "connecting" | "open" | "closed" | "error">("idle");
const error = ref("");
const terminalId = ref<string | null>(null);
const role = ref<"controller" | "spectator" | "">("");
const viewerCount = ref(0);
const canWrite = ref(true);
const pluginMode = ref(false);
const takingControl = ref(false);
const reconnecting = ref(false);
let reconnectCooldownUntil = 0;
const keybarVisible = ref((() => {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem("xacpx.terminalKeybar") : null;
  if (saved === "1") return true;
  if (saved === "0") return false;
  return !isDesktop();
})());
const ctrlArmed = ref(false);
const altArmed = ref(false);
const keyboardInset = ref(0);

let adapter: TerminalAdapter | null = null;
let viewport: TerminalViewportController | null = null;
let unsubscribe: (() => void) | null = null;
let reconnectOff: (() => void) | null = null;
let resizeObserver: ResizeObserver | null = null;
let offTouchScroll: (() => void) | null = null;
let offKeyboardInset: (() => void) | null = null;
let terminalGeneration = "";
let lastSequence = -1;
let pending: RealtimeEvent[] = [];
let epoch = 0;
let mounted = false;
let lastHost: HTMLElement | null = null;
let ownerInstanceId: string | null = null;
let ownsTerminal = false;
let exclusiveTerminal = false;
let attached = false;
let attachingSharedSessionId: string | null = null;
let attachingSharedInstanceId: string | null = null;
let refreshingViewer = false;
function newViewerId(): string {
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
let viewerId = newViewerId();
const ESC = String.fromCharCode(0x1b);

const label = computed(() => {
  if (reconnecting.value) return tr("Reconnecting…", "正在重新连接…");
  if (status.value === "open") return threadText("connected", resolveThreadLocale(props.locale));
  if (status.value === "connecting") return threadText("opening", resolveThreadLocale(props.locale));
  if (status.value === "closed") return threadText("closed", resolveThreadLocale(props.locale));
  if (status.value === "error") return tr("Error", "出错");
  return threadText("terminal", resolveThreadLocale(props.locale));
});
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));

function tr(en: string, zh: string): string {
  return resolveThreadLocale(props.locale) === "zh" ? zh : en;
}

const displayStatus = computed(() => reconnecting.value ? "connecting" : status.value);
const showUnavailable = computed(() => !reconnecting.value && (status.value === "idle"
  || status.value === "closed"
  || status.value === "error"));
const stateTitle = computed(() => {
  if (status.value === "error") return tr("Terminal unavailable", "终端不可用");
  if (status.value === "closed") return tr("Terminal disconnected", "终端已断开");
  return tr("Terminal not connected", "终端未连接");
});
const stateDetail = computed(() => status.value === "error" ? error.value.trim() : "");
const stateHint = computed(() => {
  if (status.value === "error" || status.value === "closed") {
    return tr("Reconnect to start a shell on this instance.", "重新连接以在此实例上启动终端。");
  }
  return tr("Connect to start a shell on this instance.", "连接后即可在此实例上启动终端。");
});
const canReconnect = computed(() => props.active
  && !reconnecting.value
  && status.value !== "connecting"
  && status.value !== "open");
const canType = computed(() => status.value === "open" && attached && canWrite.value);
const canTakeControl = computed(() => pluginMode.value && status.value === "open" && !canWrite.value);
const slotKey = computed(() => JSON.stringify({
  status: status.value,
  role: role.value,
  canWrite: canWrite.value,
  viewerCount: viewerCount.value,
  sessionId: terminalId.value,
}));
const overrideContext = computed(() => ({
  scope: props.scope,
  status: status.value,
  error: error.value,
  sessionId: terminalId.value,
  role: role.value,
  viewerCount: viewerCount.value,
  canWrite: canWrite.value,
  pluginMode: pluginMode.value,
  takingControl: takingControl.value,
  keybarVisible: keybarVisible.value,
  ctrlArmed: ctrlArmed.value,
  altArmed: altArmed.value,
  keyboardInset: keyboardInset.value,
  actions: {
    open,
    close: () => releaseFrontend(true),
    takeControl,
    copySelection,
    pasteClipboard,
    toggleKeybar,
    toggleModifier,
    sendKey,
    sendText,
  },
}));
const overrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  status: status.value,
  error: error.value,
  sessionId: terminalId.value,
  role: role.value,
  viewerCount: viewerCount.value,
  canWrite: canWrite.value,
  pluginMode: pluginMode.value,
  takingControl: takingControl.value,
  keybarVisible: keybarVisible.value,
  ctrlArmed: ctrlArmed.value,
  altArmed: altArmed.value,
  keyboardInset: keyboardInset.value,
}));

function isDesktop(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(min-width: 1024px)").matches;
}

function isMobile(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function theme() {
  if (typeof getComputedStyle !== "function") return undefined;
  const style = getComputedStyle(document.documentElement);
  const background = style.getPropertyValue("--bg").trim();
  const foreground = style.getPropertyValue("--fg").trim();
  return {
    ...(background ? { background } : {}),
    ...(foreground ? { foreground } : {}),
  };
}

function toggleModifier(which: "ctrl" | "alt"): void {
  if (which === "ctrl") ctrlArmed.value = !ctrlArmed.value;
  else altArmed.value = !altArmed.value;
}

function disarmMods(): void {
  ctrlArmed.value = false;
  altArmed.value = false;
}

function modified(sequence: string): string {
  let out = sequence;
  if (ctrlArmed.value) {
    if (out === "\t") out = "\t";
    else if (out.length === 1) {
      const lower = out.toLowerCase().charCodeAt(0);
      if (lower >= 97 && lower <= 122) out = String.fromCharCode(lower - 96);
    } else {
      const arrow = new RegExp(`^${ESC}\\[([A-D])$`).exec(out);
      if (arrow) out = `${ESC}[1;5${arrow[1]}`;
      const tilde = new RegExp(`^${ESC}\\[(\\d+)~$`).exec(out);
      if (tilde) out = `${ESC}[${tilde[1]};5~`;
    }
  }
  if (altArmed.value) out = ESC + out;
  return out;
}

function sendBytes(bytes: Uint8Array): void {
  const id = terminalId.value;
  if (!id || status.value !== "open" || !canWrite.value || bytes.length === 0) return;
  const sentEpoch = epoch;
  const instanceId = props.scope.instanceId;
  if (pluginMode.value) {
    void terminalWrite(props.store, {
      instanceId,
      sessionId: id,
      viewerId,
      dataBase64: bytesToBase64(bytes),
    }).then((result) => {
      if (sentEpoch !== epoch) return;
      if (result.ok) return;
      if (result.unavailable) {
        pluginMode.value = false;
        return;
      }
      // Another viewer can take control without a realtime viewer event. Ask
      // the plugin for the current role instead of claiming a write we lost.
      void refreshViewerState();
    }).catch((cause: unknown) => {
      if (sentEpoch !== epoch) return;
      error.value = cause instanceof Error ? cause.message : String(cause);
    });
    return;
  }
  void props.store.client.rpc["terminal.input"]({
    instanceId,
    terminalId: id,
    dataBase64: bytesToBase64(bytes),
  }).catch((cause: unknown) => {
    if (sentEpoch !== epoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  });
}

/** Clear through the PTY's own Ctrl+L binding - the shell owns the screen. */
function clearScreen(): void {
  if (!canType.value) return;
  disarmMods();
  sendBytes(textBytes(String.fromCharCode(12)));
  if (!isMobile()) adapter?.focus();
}

function dismissError(): void {
  error.value = "";
}

function sendText(value: string): void {
  sendBytes(textBytes(value));
}

function sendKey(sequence: string, refocus = false): void {
  if (!canType.value) return;
  sendText(modified(sequence));
  disarmMods();
  if (refocus || !isMobile()) adapter?.focus();
}

function handleData(data: string): void {
  if (!canType.value) return;
  if (data.length === 1 && (ctrlArmed.value || altArmed.value)) {
    sendText(modified(data));
    disarmMods();
    return;
  }
  if (ctrlArmed.value || altArmed.value) disarmMods();
  sendText(data);
}

function handleBinary(bytes: Uint8Array): void {
  if (canType.value) sendBytes(bytes);
}

function acceptOutput(event: RealtimeEvent): void {
  if (event.type !== "terminal.output" || event.instanceId !== props.scope.instanceId) return;
  const id = terminalId.value;
  if (!id) {
    if (pending.length < 100) pending.push(event);
    return;
  }
  if (event.terminalId !== id) return;
  if (event.generation !== terminalGeneration) {
    if (!terminalGeneration) {
      terminalGeneration = event.generation;
    } else {
      terminalGeneration = event.generation;
      lastSequence = event.sequence;
      const cols = adapter?.cols() ?? 80;
      const rows = adapter?.rows() ?? 24;
      void adapter?.resetAndReplay(base64ToBytes(event.dataBase64), cols, rows);
      return;
    }
  }
  if (event.sequence <= lastSequence) return;
  lastSequence = event.sequence;
  void adapter?.write(base64ToBytes(event.dataBase64));
}

function flushPending(): void {
  const queued = pending;
  pending = [];
  for (const event of queued) acceptOutput(event);
}

async function refreshViewerState(): Promise<void> {
  const id = terminalId.value;
  if (!id || !pluginMode.value || refreshingViewer) return;
  const current = epoch;
  const account = props.store.accountEpoch();
  const instanceId = props.scope.instanceId;
  refreshingViewer = true;
  try {
    const result = await terminalAttach(props.store, {
      instanceId,
      sessionId: id,
      viewerId,
    });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (!result.ok) {
      if (result.unavailable) pluginMode.value = false;
      return;
    }
    canWrite.value = result.data.canWrite;
    role.value = result.data.canWrite ? "controller" : "spectator";
    viewerCount.value = result.data.viewerCount || result.data.viewers.length;
  } finally {
    refreshingViewer = false;
  }
}

async function sendResize(cols: number, rows: number): Promise<void> {
  const id = terminalId.value;
  if (!id || !canWrite.value) return;
  if (pluginMode.value) {
    await terminalResize(props.store, {
      instanceId: props.scope.instanceId,
      sessionId: id,
      viewerId,
      cols,
      rows,
    }).catch(() => undefined);
    return;
  }
  await props.store.client.rpc["terminal.resize"]({
    instanceId: props.scope.instanceId,
    terminalId: id,
    cols,
    rows,
  }).catch(() => undefined);
}

function observeResize(current: TerminalAdapter): void {
  resizeObserver?.disconnect();
  if (typeof ResizeObserver === "undefined" || !host.value) return;
  let queued = false;
  resizeObserver = new ResizeObserver(() => {
    if (queued) return;
    queued = true;
    const run = () => {
      queued = false;
      if (adapter !== current || !viewport) return;
      viewport.scheduleSync("host-resize");
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
  });
  resizeObserver.observe(host.value);
}

function attachInputLifecycles(): void {
  const el = host.value;
  if (!el) return;
  offTouchScroll = bindTerminalTouchScroll({
    host: el,
    lineHeight: () => adapter?.localGeometry()?.cellHeight ?? null,
    scrollLines: (amount) => adapter?.scrollLines(amount),
  });
  offKeyboardInset = bindTerminalKeyboardInset({
    host: el,
    isMobile,
    isConnected: () => status.value === "open" && attached,
    onKeyboardInset: (px) => {
      keyboardInset.value = px;
      viewport?.setKeyboardInset(px);
    },
  });
}

function detachInputLifecycles(): void {
  offTouchScroll?.();
  offTouchScroll = null;
  offKeyboardInset?.();
  offKeyboardInset = null;
}

async function releaseFrontend(detachBackend: boolean): Promise<void> {
  epoch += 1;
  resizeObserver?.disconnect();
  resizeObserver = null;
  viewport?.dispose();
  viewport = null;
  unsubscribe?.();
  unsubscribe = null;
  reconnectOff?.();
  reconnectOff = null;
  adapter?.dispose();
  adapter = null;
  pending = [];
  const releaseViewerId = viewerId;
  const id = terminalId.value;
  const wasPlugin = pluginMode.value;
  const owned = ownsTerminal;
  const exclusive = exclusiveTerminal;
  // Release against the instance that opened this backend, not whatever scope
  // happens to be live during a slow switch.
  const instanceId = ownerInstanceId;
  attachingSharedSessionId = null;
  attachingSharedInstanceId = null;
  terminalId.value = null;
  terminalGeneration = "";
  lastSequence = -1;
  pluginMode.value = false;
  ownsTerminal = false;
  exclusiveTerminal = false;
  ownerInstanceId = null;
  attached = false;
  canWrite.value = true;
  role.value = "";
  viewerCount.value = 0;
  takingControl.value = false;
  disarmMods();
  status.value = "closed";
  if (!detachBackend || !id || !instanceId) return;
  if (wasPlugin) {
    await terminalDetach(props.store, {
      instanceId,
      sessionId: id,
      viewerId: releaseViewerId,
    }).catch(() => undefined);
  } else if (exclusive) {
    await closeCoreTerminal(instanceId, id);
  } else if (owned) {
    // A normal shared core PTY was created but never attached. Only the
    // server-owned conditional close may reclaim it; a raw close could kill
    // another device that attached in the meantime.
    await terminalCloseIfUnwatched(props.store, {
      instanceId,
      sessionId: id,
      viewerId: releaseViewerId,
    });
  }
}

let pendingRelease: TerminalCloseHandle | null = null;
let releaseInFlight: Promise<TerminalReleaseResult> | null = null;

/** Close a tab's terminal for good, unlike the everyday release that only
 *  detaches this viewer or leaves the durable PTY to its next visitor.
 *
 *  A failed close keeps its handle and the same terminate() call can retry it;
 *  callers may also retry the returned handle with releaseTerminalHandle(). */
function terminate(): Promise<TerminalReleaseResult> {
  if (releaseInFlight) return releaseInFlight;
  const run = (async (): Promise<TerminalReleaseResult> => {
    let handle = pendingRelease;
    if (!handle) {
      const id = terminalId.value;
      const instanceId = ownerInstanceId;
      // An existing shared session attaches before terminalId is published to
      // the UI/output path; this open's pending viewer still owns a release.
      const targetId = id ?? attachingSharedSessionId;
      const targetInstance = instanceId ?? attachingSharedInstanceId;
      if (!targetId || !targetInstance) return { ok: true, outcome: "nothing", closed: false };
      // Only an explicitly exclusive fallback PTY may use raw core close.
      // Shared/viewer sessions always go through the server conditional close;
      // ownership from core creation alone is not exclusivity.
      handle = exclusiveTerminal && id
        ? { kind: "core", instanceId: targetInstance, terminalId: targetId }
        : { kind: "plugin", instanceId: targetInstance, terminalId: targetId, viewerId };
      pendingRelease = handle;
      // Clear frontend state first so a later unmount or reopen cannot repeat this.
      await releaseFrontend(false);
    }
    const result = await releaseTerminalHandle(props.store, handle);
    if (result.ok) pendingRelease = null;
    return result;
  })();
  releaseInFlight = run;
  void run.finally(() => {
    if (releaseInFlight === run) releaseInFlight = null;
  });
  return run;
}

function acknowledgeRelease(handle: TerminalCloseHandle): void {
  if (pendingRelease === handle) pendingRelease = null;
}

defineExpose({ terminate, acknowledgeRelease });

interface CoreTerminal {
  terminalId: string;
  generation: string;
}

async function openCoreTerminal(
  instanceId: string,
  dim: { cols: number; rows: number },
  exclusive = false,
): Promise<CoreTerminal> {
  const result = await props.store.client.rpc["terminal.open"]({
    instanceId,
    threadId: props.scope.threadId,
    cols: dim.cols,
    rows: dim.rows,
    ...(exclusive ? { exclusive: true } : {}),
  });
  return { terminalId: result.terminalId, generation: result.generation };
}

function applyCoreTerminal(instanceId: string, opened: CoreTerminal, exclusive = false): void {
  terminalId.value = opened.terminalId;
  terminalGeneration = opened.generation;
  lastSequence = -1;
  ownerInstanceId = instanceId;
  ownsTerminal = true;
  exclusiveTerminal = exclusive;
  // A new live PTY supersedes any local retry pointer to an older failed close.
  pendingRelease = null;
  attachingSharedSessionId = null;
  attachingSharedInstanceId = null;
}

async function closeCoreTerminal(instanceId: string, id: string): Promise<void> {
  await props.store.client.rpc["terminal.close"]({
    instanceId,
    terminalId: id,
  }).catch(() => undefined);
}

async function detachViewer(instanceId: string, sessionId: string, viewer = viewerId): Promise<void> {
  await terminalDetach(props.store, {
    instanceId,
    sessionId,
    viewerId: viewer,
  }).catch(() => undefined);
}

function applyAttachment(instanceId: string, result: {
  sessionId: string;
  terminalId: string;
  buffer: string;
  replay: string;
  lastSeq: number;
  viewerCount: number;
  canWrite: boolean;
  viewers: string[];
}): void {
  terminalId.value = result.terminalId || result.sessionId;
  terminalGeneration = "";
  lastSequence = result.lastSeq;
  viewerCount.value = result.viewerCount || result.viewers.length;
  canWrite.value = result.canWrite;
  role.value = result.canWrite ? "controller" : "spectator";
  pluginMode.value = true;
  ownerInstanceId = instanceId;
  attached = true;
  attachingSharedSessionId = null;
  attachingSharedInstanceId = null;
  // A new live attachment supersedes any local retry pointer to an older
  // failed close (same or different terminal id).
  pendingRelease = null;
}

async function open(): Promise<void> {
  if (!props.active || !host.value) return;
  await releaseFrontend(true);
  if (!props.active || !host.value) return;
  const myEpoch = epoch;
  viewerId = newViewerId();
  const myViewerId = viewerId;
  const accountEpoch = props.store.accountEpoch();
  const instanceId = props.scope.instanceId;
  status.value = "connecting";
  error.value = "";
  pending = [];

  const current = createTerminalAdapter(host.value, {
    cols: 80,
    rows: 24,
    theme: theme(),
    onData: handleData,
    onBinary: handleBinary,
  });
  adapter = current;
  unsubscribe = props.store.client.subscribe(acceptOutput);
  reconnectOff = props.store.client.onReconnect(() => { void open(); });

  try {
    await current.ready();
    if (myEpoch !== epoch || accountEpoch !== props.store.accountEpoch() || adapter !== current) return;
    const dim = current.fit(keyboardInset.value) ?? { cols: 80, rows: 24 };
    current.resize(dim.cols, dim.rows);

    const sessions = await terminalSessions(props.store, {
      instanceId,
      threadId: props.scope.threadId,
    });
    if (myEpoch !== epoch || accountEpoch !== props.store.accountEpoch()) return;

    const stale = () => myEpoch !== epoch || accountEpoch !== props.store.accountEpoch();
    const openExclusiveFallback = async (): Promise<boolean> => {
      const opened = await openCoreTerminal(instanceId, dim, true);
      if (stale()) {
        await closeCoreTerminal(instanceId, opened.terminalId);
        return false;
      }
      applyCoreTerminal(instanceId, opened, true);
      pluginMode.value = false;
      attached = true;
      canWrite.value = true;
      role.value = "controller";
      viewerCount.value = 1;
      return true;
    };

    if (!sessions.ok) {
      // No plugin session catalog: do not publish a shared PTY whose viewers
      // and cleanup cannot be tracked. Open an explicitly exclusive fallback.
      if (!(await openExclusiveFallback())) return;
    } else {
      const existing = [...sessions.data.sessions].filter((session) => session.alive).sort((left, right) => {
        const byDate = (right.createdAt ?? "").localeCompare(left.createdAt ?? "");
        return byDate || right.terminalId.localeCompare(left.terminalId);
      })[0];

      let sessionId = existing?.terminalId;
      let createdSharedId: string | undefined;
      if (sessionId) {
        // Publish only after attach succeeds, so a stale attach can tell whether
        // a newer open already took over the same persistent session. The
        // pending open still holds its session/viewer pair for terminate().
        terminalGeneration = "";
        attachingSharedSessionId = sessionId;
        attachingSharedInstanceId = instanceId;
      } else {
        const opened = await openCoreTerminal(instanceId, dim);
        if (stale()) {
          await terminalCloseIfUnwatched(props.store, { instanceId, sessionId: opened.terminalId });
          return;
        }
        applyCoreTerminal(instanceId, opened);
        sessionId = opened.terminalId;
        createdSharedId = opened.terminalId;
      }

      const attachedSession = sessionId;
      const attachment = await terminalAttach(props.store, {
        instanceId,
        sessionId: attachedSession,
        viewerId: myViewerId,
        maxBytes: 256 * 1024,
      });
      if (stale()) {
        // Release only this open's viewer. For a shared PTY this attempt
        // created, the same atomic conditional close also reclaims it when no
        // other viewer (including a newer open on this PTY) remains.
        if (createdSharedId) {
          await terminalCloseIfUnwatched(props.store, {
            instanceId,
            sessionId: createdSharedId,
            viewerId: myViewerId,
          });
        } else if (attachment.ok) {
          await detachViewer(instanceId, attachedSession, myViewerId);
        }
        return;
      }
      if (attachment.ok) {
        applyAttachment(instanceId, attachment.data);
        if (attachment.data.buffer) await current.write(textBytes(attachment.data.buffer));
      } else {
        attachingSharedSessionId = null;
        attachingSharedInstanceId = null;
        if (createdSharedId) {
          // The shared core PTY was created normally but this viewer never
          // registered. Reclaim only conditionally; if another device attached
          // it, still-watched leaves it alive.
          await terminalCloseIfUnwatched(props.store, {
            instanceId,
            sessionId: createdSharedId,
            viewerId: myViewerId,
          });
          if (stale()) return;
        }
        // Plugin attach unavailable or failed: a shared session or newly
        // created shared PTY cannot be inferred exclusive. Open a separate
        // explicit exclusive fallback for this tab.
        if (!(await openExclusiveFallback())) return;
      }
    }

    if (myEpoch !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    status.value = "open";
    flushPending();
    viewport = createTerminalViewportController({
      host: host.value,
      adapter: current,
      canResizeRemote: () => canWrite.value,
      sendRemoteResize: (cols, rows) => { void sendResize(cols, rows); },
    });
    if (keyboardInset.value > 0) viewport.setKeyboardInset(keyboardInset.value);
    viewport.start();
    observeResize(current);
    if (canWrite.value) current.focus();
  } catch (cause) {
    if (myEpoch !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    status.value = "error";
    error.value = cause instanceof Error ? cause.message : String(cause);
    current.dispose();
    if (adapter === current) adapter = null;
    unsubscribe?.();
    unsubscribe = null;
    reconnectOff?.();
    reconnectOff = null;
    attached = false;
    pluginMode.value = false;
    attachingSharedSessionId = null;
    attachingSharedInstanceId = null;
  }
}

async function takeControl(): Promise<void> {
  const id = terminalId.value;
  if (!id || !canTakeControl.value || takingControl.value) return;
  takingControl.value = true;
  error.value = "";
  const current = epoch;
  const account = props.store.accountEpoch();
  const instanceId = props.scope.instanceId;
  try {
    const result = await terminalTakeover(props.store, {
      instanceId,
      sessionId: id,
      viewerId,
    });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (!result.ok) throw new Error(result.message);
    canWrite.value = result.data.canWrite;
    role.value = result.data.canWrite ? "controller" : "spectator";
    viewerCount.value = result.data.viewerCount || result.data.viewers.length;
    if (canWrite.value) {
      adapter?.focus();
      viewport?.forceSync("takeover");
    }
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === epoch && account === props.store.accountEpoch()) takingControl.value = false;
  }
}

async function reconnect(): Promise<void> {
  if (!canReconnect.value || Date.now() < reconnectCooldownUntil) return;
  reconnectCooldownUntil = Date.now() + 250;
  reconnecting.value = true;
  try {
    await open();
  } finally {
    reconnecting.value = false;
  }
}

async function copySelection(): Promise<void> {
  const selection = window.getSelection()?.toString() || adapter?.getSelection() || "";
  if (!selection) return;
  try { await navigator.clipboard?.writeText(selection); } catch { /* clipboard blocked */ }
  if (!isMobile()) adapter?.focus();
}

async function pasteClipboard(): Promise<void> {
  if (!canType.value) return;
  try {
    const value = await navigator.clipboard?.readText();
    if (value) sendKey(value, true);
  } catch { /* clipboard blocked or unavailable */ }
}

function toggleKeybar(): void {
  keybarVisible.value = !keybarVisible.value;
  try { localStorage.setItem("xacpx.terminalKeybar", keybarVisible.value ? "1" : "0"); } catch { /* ignore */ }
}

function onPageHide(): void {
  // A refresh or discarded tab must release the viewer, but the durable PTY
  // stays for the next attach. Core-only fallback has no viewer to release.
  const id = terminalId.value;
  if (!pluginMode.value || !id || !ownerInstanceId) return;
  void terminalDetach(props.store, {
    instanceId: ownerInstanceId,
    sessionId: id,
    viewerId,
  }).catch(() => undefined);
}

watch(
  () => [props.scope.instanceId, props.scope.threadId, props.active] as const,
  ([, , active]) => {
    if (active) void open();
    else void releaseFrontend(true);
  },
);

// A whole-surface plugin override unmounts the native child subtree but keeps
// this component alive, so `host` is what signals "native terminal gone" and
// "native terminal back". Detach the viewer on the way out without killing the
// durable PTY; reconnect when the native subtree returns.
watch(host, (element) => {
  if (!mounted || element === lastHost) return;
  lastHost = element;
  if (element) void open();
  else void releaseFrontend(true);
});

onMounted(() => {
  mounted = true;
  lastHost = host.value;
  attachInputLifecycles();
  window.addEventListener("pagehide", onPageHide);
  if (props.active) void open();
});

onBeforeUnmount(() => {
  mounted = false;
  detachInputLifecycles();
  window.removeEventListener("pagehide", onPageHide);
  void releaseFrontend(true);
});
</script>

<template>
  <PluginSlot name="terminal.view" replace :context="overrideContext" :context-key="overrideContextKey">
  <section
    class="thread-terminal"
    data-test="thread-terminal"
    :style="keyboardInset ? { paddingBottom: `${keyboardInset}px` } : undefined"
  >
    <header class="thread-terminal-bar">
      <div class="thread-terminal-identity">
        <TerminalSquare :size="14" class="thread-terminal-icon" aria-hidden="true" />
        <span class="thread-terminal-title" :title="`${scope.instanceId} / ${scope.threadId}`">{{ scope.threadId }}</span>
        <span
          v-if="displayStatus !== 'open'"
          class="thread-terminal-status"
          data-test="thread-terminal-status"
          :data-status="displayStatus"
          role="status"
          aria-live="polite"
        >
          <span class="thread-terminal-status-dot" aria-hidden="true" />
          <span class="thread-terminal-status-label">{{ label }}</span>
        </span>
        <span v-if="pluginMode && role" class="thread-terminal-role" data-test="terminal-role">
          {{ role === "controller" ? i18nT("terminal.role.controller") : i18nT("terminal.role.spectator") }}
        </span>
        <span v-if="viewerCount > 1" class="thread-terminal-viewers" data-test="terminal-viewers">
          {{ i18nT("terminal.viewers", { count: viewerCount }) }}
        </span>
      </div>
      <div class="thread-terminal-actions">
        <PluginSlot
          name="terminal.toolbar"
          :context-key="slotKey"
          :context="{ scope, status, role, canWrite, viewerCount, sessionId: terminalId }"
        />
        <button
          type="button"
          data-test="thread-terminal-reconnect"
          :title="tr('Reconnect', '重新连接')"
          :aria-label="tr('Reconnect', '重新连接')"
          :disabled="!canReconnect"
          @click="void reconnect()"
        >
          <RotateCw :size="14" :class="{ spin: reconnecting }" />
        </button>
        <button
          type="button"
          data-test="thread-terminal-clear"
          :title="tr('Clear screen', '清屏')"
          :aria-label="tr('Clear screen', '清屏')"
          :disabled="!canType || reconnecting"
          @click="clearScreen"
        >
          <Eraser :size="14" />
        </button>
        <button type="button" data-test="thread-terminal-copy" :title="t('copySelection')" :aria-label="t('copySelection')" @click="void copySelection()">
          <Copy :size="14" />
        </button>
        <button
          type="button"
          data-test="thread-terminal-paste"
          :title="t('pasteClipboard')"
          :aria-label="t('pasteClipboard')"
          :disabled="!canType"
          @click="void pasteClipboard()"
        >
          <ClipboardPaste :size="14" />
        </button>
        <button
          type="button"
          data-test="toggle-keybar"
          :aria-label="keybarVisible ? i18nT('terminal.keybar.hide') : i18nT('terminal.keybar.show')"
          :title="keybarVisible ? i18nT('terminal.keybar.hide') : i18nT('terminal.keybar.show')"
          :aria-pressed="keybarVisible"
          :class="{ active: keybarVisible }"
          @click="toggleKeybar"
        >
          <Keyboard :size="14" />
        </button>
      </div>
    </header>

    <div v-if="error && status === 'open'" class="thread-terminal-alert" data-test="thread-terminal-error" role="alert">
      <AlertTriangle :size="14" aria-hidden="true" />
      <span>{{ error }}</span>
      <button type="button" :aria-label="tr('Dismiss', '关闭')" :title="tr('Dismiss', '关闭')" @click="dismissError">
        <X :size="13" />
      </button>
    </div>

    <div v-if="canTakeControl" class="thread-terminal-spectator" data-test="terminal-spectator-banner">
      <span>{{ i18nT("terminal.spectatorHint") }}</span>
      <button type="button" data-test="terminal-take-over" :disabled="takingControl" @click="void takeControl()">
        {{ takingControl ? i18nT("common.loading") : i18nT("terminal.takeControl") }}
      </button>
    </div>

    <div class="thread-terminal-surface">
      <div ref="host" class="thread-terminal-host" data-test="thread-terminal-host" />
      <div v-if="showUnavailable" class="thread-terminal-state" data-test="thread-terminal-unavailable" role="alert">
        <AlertTriangle :size="24" aria-hidden="true" />
        <h3>{{ stateTitle }}</h3>
        <p v-if="stateDetail" class="thread-terminal-state-detail">{{ stateDetail }}</p>
        <p class="thread-terminal-state-hint">{{ stateHint }}</p>
        <button
          type="button"
          class="thread-terminal-state-action"
          data-test="thread-terminal-retry"
          :disabled="reconnecting || status === 'connecting'"
          @click="void reconnect()"
        >
          <RotateCw :size="14" :class="{ spin: reconnecting }" />
          {{ reconnecting ? tr('Reconnecting…', '正在重新连接…') : tr('Retry', '重试') }}
        </button>
      </div>
    </div>

    <div v-if="keybarVisible" class="thread-terminal-keybar" data-test="keybar">
      <button type="button" data-test="key-esc" :disabled="!canType" @click="sendKey(ESC)">Esc</button>
      <button type="button" data-test="key-tab" :disabled="!canType" @click="sendKey('\t')">Tab</button>
      <button type="button" data-test="key-ctrl" :class="{ active: ctrlArmed }" :aria-pressed="ctrlArmed" @click="toggleModifier('ctrl')">Ctrl</button>
      <button type="button" data-test="key-alt" :class="{ active: altArmed }" :aria-pressed="altArmed" @click="toggleModifier('alt')">Alt</button>
      <span class="thread-terminal-keybar-sep" aria-hidden="true" />
      <button type="button" data-test="key-left" :disabled="!canType" :aria-label="i18nT('terminal.keybar.left')" @click="sendKey(`${ESC}[D`)"><ChevronLeft :size="14" /></button>
      <button type="button" data-test="key-up" :disabled="!canType" :aria-label="i18nT('terminal.keybar.up')" @click="sendKey(`${ESC}[A`)"><ChevronUp :size="14" /></button>
      <button type="button" data-test="key-down" :disabled="!canType" :aria-label="i18nT('terminal.keybar.down')" @click="sendKey(`${ESC}[B`)"><ChevronDown :size="14" /></button>
      <button type="button" data-test="key-right" :disabled="!canType" :aria-label="i18nT('terminal.keybar.right')" @click="sendKey(`${ESC}[C`)"><ChevronRight :size="14" /></button>
      <span class="thread-terminal-keybar-sep" aria-hidden="true" />
      <button type="button" data-test="key-ctrl-c" :disabled="!canType" @click="sendKey(String.fromCharCode(3))">Ctrl+C</button>
      <button type="button" data-test="key-ctrl-d" :disabled="!canType" @click="sendKey(String.fromCharCode(4))">Ctrl+D</button>
      <button type="button" data-test="key-paste" :disabled="!canType" @click="void pasteClipboard()">
        <ClipboardPaste :size="14" />{{ i18nT("terminal.keybar.paste") }}
      </button>
    </div>
  </section>
  </PluginSlot>
</template>

<style scoped>
.thread-terminal {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
  transition: padding-bottom 160ms ease;
}
.thread-terminal-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  min-height: 2.5rem;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-terminal-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  row-gap: 0.25rem;
  flex: 1 1 12rem;
  min-width: 0;
}
.thread-terminal-icon {
  flex: 0 0 auto;
}
.thread-terminal-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-terminal-status {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  flex: 0 1 auto;
  min-width: 0;
  max-width: min(60vw, 18rem);
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 72%, transparent);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.25;
}
.thread-terminal-status-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-terminal-status-dot {
  flex: 0 0 auto;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--fg-muted);
}
.thread-terminal-status[data-status="connecting"] { color: var(--accent); }
.thread-terminal-status[data-status="connecting"] .thread-terminal-status-dot { background: var(--accent); }
.thread-terminal-status[data-status="error"] { color: var(--danger); }
.thread-terminal-status[data-status="error"] .thread-terminal-status-dot { background: var(--danger); }
.thread-terminal-status[data-status="closed"] { color: var(--danger); }
.thread-terminal-status[data-status="closed"] .thread-terminal-status-dot { background: var(--danger); }
.thread-terminal-role,
.thread-terminal-viewers {
  flex: 0 0 auto;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.thread-terminal-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.125rem;
  margin-left: auto;
  min-width: 0;
}
.thread-terminal-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-terminal-actions button:hover,
.thread-terminal-actions button.active,
.thread-terminal-keybar button.active {
  background: var(--surface);
  color: var(--fg);
}
.thread-terminal-actions button:disabled {
  opacity: 0.42;
  cursor: default;
}
.thread-terminal-alert {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  background: color-mix(in srgb, var(--danger) 8%, var(--bg));
  color: var(--fg);
  font-size: 0.75rem;
}
.thread-terminal-alert span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.thread-terminal-alert button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 1.5rem;
  height: 1.5rem;
  margin-left: auto;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-terminal-alert button:hover {
  background: var(--surface);
  color: var(--fg);
}
.thread-terminal-spectator {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  color: var(--fg);
  font-size: 0.75rem;
}
.thread-terminal-spectator button {
  margin-left: auto;
  border: 1px solid var(--accent);
  border-radius: 0.375rem;
  background: var(--accent);
  color: var(--on-accent, #fff);
  padding: 0.1875rem 0.5rem;
  font: inherit;
  cursor: pointer;
}
.thread-terminal-host {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.thread-terminal-surface {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
}
.thread-terminal-state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 1.5rem;
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  color: var(--fg-muted);
  text-align: center;
}
.thread-terminal-state h3 {
  margin: 0;
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 600;
}
.thread-terminal-state-detail,
.thread-terminal-state-hint {
  max-width: 32rem;
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.thread-terminal-state-detail {
  color: var(--fg);
}
.thread-terminal-state-hint {
  color: var(--fg-muted);
}
.thread-terminal-state-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  min-height: 2rem;
  margin-top: 0.25rem;
  padding: 0 0.75rem;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
  border-radius: 0.5rem;
  background: var(--accent);
  color: var(--on-accent, #fff);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease;
}
.thread-terminal-state-action:hover {
  background: color-mix(in srgb, var(--accent) 88%, #000);
}
.thread-terminal-state-action:disabled {
  opacity: 0.6;
  cursor: default;
}
.thread-terminal-keybar {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex: 0 0 auto;
  overflow-x: auto;
  padding: 0.375rem 0.5rem calc(0.375rem + env(safe-area-inset-bottom));
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface) 80%, transparent);
  scrollbar-width: thin;
}
.thread-terminal-keybar button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  flex: 0 0 auto;
  min-height: 1.75rem;
  padding: 0 0.5rem;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--bg);
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.thread-terminal-keybar button:disabled {
  opacity: 0.4;
  cursor: default;
}
.thread-terminal-keybar-sep {
  flex: 0 0 auto;
  width: 1px;
  height: 1rem;
  background: var(--border);
}
@media (max-width: 640px), (pointer: coarse) {
  .thread-terminal-identity {
    flex-basis: 100%;
  }
  .thread-terminal-actions {
    width: 100%;
    margin-left: 0;
    justify-content: flex-start;
  }
  .thread-terminal-actions button {
    width: 2.75rem;
    height: 2.75rem;
  }
  .thread-terminal-alert button {
    width: 2.75rem;
    height: 2.75rem;
  }
  .thread-terminal-state {
    padding: 1rem;
  }
  .thread-terminal-state-action {
    min-height: 2.75rem;
    padding: 0 1rem;
  }
  .thread-terminal-keybar button {
    min-height: 2.75rem;
  }
  .thread-terminal-spectator button {
    min-height: 2.75rem;
  }
}

@keyframes thread-terminal-status-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}
@keyframes thread-terminal-state-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes thread-terminal-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: no-preference) {
  .thread-terminal-status-dot {
    transition: background-color 140ms ease;
  }
  .thread-terminal-status[data-status="connecting"] .thread-terminal-status-dot {
    animation: thread-terminal-status-pulse 1.4s ease-in-out infinite;
  }
  .thread-terminal-state {
    animation: thread-terminal-state-in 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .spin {
    animation: thread-terminal-spin 900ms linear infinite;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-terminal { transition: none; }
  .thread-terminal-actions button,
  .thread-terminal-alert button,
  .thread-terminal-state-action,
  .thread-terminal-status-dot { transition: none; }
  .thread-terminal-state { animation: none; }
  .spin { animation: none; }
}
</style>
