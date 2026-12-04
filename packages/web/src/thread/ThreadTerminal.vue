<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Copy, ClipboardPaste, TerminalSquare } from "lucide-vue-next";
import { createTerminalAdapter, type TerminalAdapter } from "../lib/terminal-adapter";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  active?: boolean;
  locale?: ThreadLocale | string;
}>(), { active: true });

const host = ref<HTMLDivElement | null>(null);
const status = ref<"idle" | "connecting" | "open" | "error" | "closed">("idle");
const error = ref<string>("");
const terminalId = ref<string | null>(null);
let adapter: TerminalAdapter | null = null;
let unsubscribe: (() => void) | null = null;
let reconnectOff: (() => void) | null = null;
let resizeObserver: ResizeObserver | null = null;
let terminalGeneration = "";
let lastSequence = -1;
let opening = 0;
let pending: RealtimeEvent[] = [];

const label = computed(() => {
  const locale = resolveThreadLocale(props.locale);
  if (status.value === "open") return threadText("connected", locale);
  if (status.value === "connecting") return threadText("opening", locale);
  if (status.value === "closed") return threadText("closed", locale);
  if (status.value === "error") return error.value || threadText("terminalUnavailable", locale);
  return threadText("terminal", locale);
});
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));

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

function sendInput(bytes: Uint8Array): void {
  const id = terminalId.value;
  if (!id || status.value !== "open" || bytes.length === 0) return;
  void props.store.client.rpc["terminal.input"]({
    instanceId: props.scope.instanceId,
    terminalId: id,
    dataBase64: bytesToBase64(bytes),
  }).catch((cause: unknown) => {
    error.value = cause instanceof Error ? cause.message : String(cause);
  });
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
    terminalGeneration = event.generation;
    lastSequence = event.sequence;
    const cols = adapter?.cols() ?? 80;
    const rows = adapter?.rows() ?? 24;
    void adapter?.resetAndReplay(base64ToBytes(event.dataBase64), cols, rows);
    return;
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

async function open(): Promise<void> {
  if (!props.active || !host.value) return;
  // A scope change or reconnect opens a fresh server terminal; close the old
  // one first so it cannot outlive the pane that owned it.
  await close();
  const attempt = ++opening;
  status.value = "connecting";
  error.value = "";
  terminalId.value = null;
  lastSequence = -1;
  pending = [];

  const current = createTerminalAdapter(host.value, {
    cols: 80,
    rows: 24,
    theme: theme(),
    onData: (data) => sendInput(new TextEncoder().encode(data)),
    onBinary: (data) => sendInput(data),
  });
  adapter = current;
  unsubscribe = props.store.client.subscribe(acceptOutput);
  reconnectOff = props.store.client.onReconnect(() => { void open(); });

  try {
    await current.ready();
    if (attempt !== opening) return;
    const dims = current.fit() ?? { cols: 80, rows: 24 };
    current.resize(dims.cols, dims.rows);
    const result = await props.store.client.rpc["terminal.open"]({
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
      cols: dims.cols,
      rows: dims.rows,
    });
    if (attempt !== opening) {
      void props.store.client.rpc["terminal.close"]({
        instanceId: props.scope.instanceId,
        terminalId: result.terminalId,
      }).catch(() => {});
      return;
    }
    terminalId.value = result.terminalId;
    terminalGeneration = result.generation;
    status.value = "open";
    flushPending();
    current.focus();
    observeResize(current);
  } catch (cause) {
    if (attempt !== opening) return;
    status.value = "error";
    error.value = cause instanceof Error ? cause.message : String(cause);
    current.dispose();
    if (adapter === current) adapter = null;
    unsubscribe?.();
    unsubscribe = null;
    reconnectOff?.();
    reconnectOff = null;
  }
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
      if (adapter !== current || status.value !== "open") return;
      const dims = current.fit();
      if (!dims) return;
      if (dims.cols === current.cols() && dims.rows === current.rows()) return;
      current.resize(dims.cols, dims.rows);
      const id = terminalId.value;
      if (!id) return;
      void props.store.client.rpc["terminal.resize"]({
        instanceId: props.scope.instanceId,
        terminalId: id,
        cols: dims.cols,
        rows: dims.rows,
      }).catch(() => {});
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
  });
  resizeObserver.observe(host.value);
}

async function close(notifyServer = true): Promise<void> {
  opening++;
  resizeObserver?.disconnect();
  resizeObserver = null;
  unsubscribe?.();
  unsubscribe = null;
  reconnectOff?.();
  reconnectOff = null;
  adapter?.dispose();
  adapter = null;
  pending = [];
  const id = terminalId.value;
  terminalId.value = null;
  status.value = "closed";
  if (!notifyServer || !id) return;
  await props.store.client.rpc["terminal.close"]({
    instanceId: props.scope.instanceId,
    terminalId: id,
  }).catch(() => {});
}

async function copySelection(): Promise<void> {
  const selection = adapter?.getSelection() ?? "";
  if (!selection) return;
  try { await navigator.clipboard?.writeText(selection); } catch { /* clipboard blocked */ }
}

async function pasteClipboard(): Promise<void> {
  if (status.value !== "open") return;
  try {
    const value = await navigator.clipboard?.readText();
    if (value) sendInput(new TextEncoder().encode(value));
  } catch { /* clipboard blocked */ }
}

watch(
  () => [props.scope.instanceId, props.scope.threadId, props.active] as const,
  ([, , active]) => {
    if (active) void open();
    else void close();
  },
);

onMounted(() => {
  if (props.active) void open();
});

onBeforeUnmount(() => {
  void close();
});
</script>

<template>
  <section class="thread-terminal" data-test="thread-terminal">
    <header class="thread-terminal-bar">
      <TerminalSquare :size="14" />
      <span class="thread-terminal-title">{{ scope.threadId }}</span>
      <span class="thread-terminal-status" :data-status="status">{{ label }}</span>
      <div class="thread-terminal-actions">
        <button v-if="status === 'error'" type="button" class="thread-terminal-retry" data-test="thread-terminal-retry" @click="void open()">{{ t('retry') }}</button>
        <button type="button" data-test="thread-terminal-copy" :aria-label="t('copySelection')" @click="void copySelection()">
          <Copy :size="14" />
        </button>
        <button type="button" data-test="thread-terminal-paste" :aria-label="t('pasteClipboard')" @click="void pasteClipboard()">
          <ClipboardPaste :size="14" />
        </button>
      </div>
    </header>
    <div ref="host" class="thread-terminal-host" data-test="thread-terminal-host" />
  </section>
</template>

<style scoped>
.thread-terminal {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
}
.thread-terminal-bar {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-terminal-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-terminal-status {
  margin-left: auto;
  color: var(--fg-muted);
}
.thread-terminal-status[data-status="open"] {
  color: var(--success, var(--accent));
}
.thread-terminal-status[data-status="error"] {
  color: var(--danger);
}
.thread-terminal-actions {
  display: flex;
  gap: 0.125rem;
}
.thread-terminal-actions button {
  display: grid;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-terminal-actions button:hover {
  background: var(--surface);
  color: var(--fg);
}
.thread-terminal-actions .thread-terminal-retry {
  width: auto;
  padding: 0 0.4rem;
  font: inherit;
}
.thread-terminal-host {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>
