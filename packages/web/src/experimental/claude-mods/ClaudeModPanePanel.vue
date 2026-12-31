<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ClaudeModTreeRenderer from "./ClaudeModTreeRenderer.vue";
import { normalizePaneSnapshot } from "./tree";
import type {
  ClaudeModPaneSnapshot,
  ClaudeModRendererInputPayload,
  ClaudeModRendererPressPayload,
  ClaudeModRendererSelectPayload,
} from "./types";

const props = withDefaults(defineProps<{
  bridgeUrl?: string;
  initialState?: ClaudeModPaneSnapshot | null;
  locale?: string;
  layout?: "dock" | "inline" | "auto";
}>(), {
  locale: "en",
  layout: "auto",
});

const snapshot = ref<ClaudeModPaneSnapshot | null>(props.initialState ?? null);
const error = ref<string | null>(null);
const loading = ref(false);
const viewportWidth = ref(typeof window === "undefined" ? 1440 : window.innerWidth);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let disposed = false;

const isZh = computed(() => props.locale.toLowerCase().startsWith("zh"));
const baseUrl = computed(() => (props.bridgeUrl ?? "").trim().replace(/\/$/, ""));
const resolvedLayout = computed<"dock" | "inline">(() => {
  if (props.layout === "dock" || props.layout === "inline") return props.layout;
  return viewportWidth.value >= 800 ? "dock" : "inline";
});
const activePaneId = computed(() => snapshot.value?.shownPaneId ?? snapshot.value?.panes[0]?.id ?? "pane-probe");
const paneTitle = computed(() => snapshot.value?.panes.find((pane) => pane.id === activePaneId.value)?.title ?? activePaneId.value);
const connected = computed(() => snapshot.value?.connected === true);
const displayError = computed(() => error.value ?? snapshot.value?.error ?? null);
const viewportLabel = computed(() => {
  const viewport = snapshot.value?.viewport;
  if (!viewport) return "";
  return `${viewport.columns}×${viewport.rows}${viewport.isFullscreen ? " fullscreen" : ""}`;
});

function text(en: string, zh: string): string {
  return isZh.value ? zh : en;
}

async function fetchState(): Promise<void> {
  if (!baseUrl.value) {
    error.value = text("Experiment bridge URL is not configured.", "未配置实验桥接地址。");
    return;
  }
  if (loading.value) return;
  loading.value = true;
  try {
    const response = await fetch(`${baseUrl.value}/state`, { headers: { Accept: "application/json" } });
    const body = await response.json().catch(() => null) as { ok?: boolean; state?: unknown; error?: string } | null;
    if (!response.ok || !body?.ok) {
      throw new Error(body?.error ?? `HTTP ${response.status}`);
    }
    const next = normalizePaneSnapshot(body.state);
    if (!next) throw new Error("Invalid pane state payload");
    if (disposed) return;
    snapshot.value = next;
    error.value = next.error ?? null;
  } catch (cause) {
    if (disposed) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
  }
}

async function dispatch(action: Record<string, unknown>): Promise<void> {
  if (!baseUrl.value) {
    error.value = text("Experiment bridge URL is not configured.", "未配置实验桥接地址。");
    return;
  }
  try {
    const response = await fetch(`${baseUrl.value}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(action),
    });
    const body = await response.json().catch(() => null) as { ok?: boolean; state?: unknown; error?: string } | null;
    const next = normalizePaneSnapshot(body?.state);
    if (next && !disposed) snapshot.value = next;
    if (!response.ok || !body?.ok) {
      error.value = body?.error ?? `HTTP ${response.status}`;
      return;
    }
    error.value = next?.error ?? null;
  } catch (cause) {
    if (disposed) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function onAbovePress(payload: ClaudeModRendererPressPayload): void {
  void dispatch({ type: "press", ...payload });
}

function onPanePress(payload: ClaudeModRendererPressPayload): void {
  void dispatch({ type: "press", ...payload });
}

function dispatchInput(site: "above" | "pane", payload: ClaudeModRendererInputPayload): void {
  void dispatch({
    type: "input",
    ...payload,
    component: site === "pane" ? "Pane" : "AbovePrompt",
    instanceId: site === "pane" ? activePaneId.value : "above-prompt",
  });
}

function dispatchSelect(site: "above" | "pane", payload: ClaudeModRendererSelectPayload): void {
  void dispatch({
    type: "select",
    ...payload,
    component: site === "pane" ? "Pane" : "AbovePrompt",
    instanceId: site === "pane" ? activePaneId.value : "above-prompt",
  });
}

function onAboveInput(payload: ClaudeModRendererInputPayload): void {
  dispatchInput("above", payload);
}

function onAboveSelect(payload: ClaudeModRendererSelectPayload): void {
  dispatchSelect("above", payload);
}

function onPaneInput(payload: ClaudeModRendererInputPayload): void {
  dispatchInput("pane", payload);
}

function onPaneSelect(payload: ClaudeModRendererSelectPayload): void {
  dispatchSelect("pane", payload);
}

function onResize(): void {
  viewportWidth.value = window.innerWidth;
}

watch(() => props.bridgeUrl, () => {
  void fetchState();
});

onMounted(() => {
  window.addEventListener("resize", onResize);
  void fetchState();
  pollTimer = setInterval(() => {
    if (!snapshot.value || !connected.value) void fetchState();
  }, 1500);
});

onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("resize", onResize);
  if (pollTimer) clearInterval(pollTimer);
});
</script>

<template>
  <aside
    class="claude-mod-pane-panel"
    :class="`is-${resolvedLayout}`"
    :data-layout="resolvedLayout"
    :lang="isZh ? 'zh-CN' : 'en'"
    data-test="claude-mod-pane-panel"
    :aria-label="text('Claude Pane Mods experiment', 'Claude Pane Mods 实验面板')"
  >
    <header class="cmp-header">
      <div class="cmp-heading">
        <span class="cmp-status-dot" :class="{ 'is-on': connected }" aria-hidden="true" />
        <span class="cmp-title">{{ text("Claude Pane Mods", "Claude Pane Mods") }}</span>
        <span class="cmp-badge">EXP</span>
      </div>
      <div class="cmp-header-actions">
        <span v-if="snapshot" class="cmp-connection" data-test="claude-mod-connection">
          {{ connected ? text("connected", "已连接") : text("waiting", "连接中") }}
        </span>
        <button
          type="button"
          class="cmp-refresh"
          data-test="claude-mod-refresh"
          :disabled="loading"
          @click="fetchState"
        >{{ text("Refresh", "刷新") }}</button>
      </div>
    </header>

    <div v-if="displayError" class="cmp-error" role="alert" data-test="claude-mod-error">
      <span>{{ displayError }}</span>
      <button type="button" class="cmp-retry" @click="fetchState">{{ text("Retry", "重试") }}</button>
    </div>

    <div v-if="snapshot" class="cmp-content">
      <div class="cmp-meta" data-test="claude-mod-meta">
        <span>{{ snapshot.surface }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ snapshot.clientId }}</span>
        <template v-if="viewportLabel">
          <span aria-hidden="true">·</span>
          <span>{{ viewportLabel }}</span>
        </template>
      </div>

      <section
        class="cmp-section cmp-above"
        aria-label="AbovePrompt"
        data-test="claude-mod-above-prompt"
      >
        <div class="cmp-section-label">AbovePrompt</div>
        <ClaudeModTreeRenderer
          v-if="snapshot.abovePrompt !== null"
          :tree="snapshot.abovePrompt"
          :layout="resolvedLayout"
          @press="onAbovePress"
          @input="onAboveInput"
          @select="onAboveSelect"
        />
        <div v-else class="cmp-empty">{{ text("Nothing rendered above the prompt.", "提示框上方暂无内容。") }}</div>
      </section>

      <section
        class="cmp-section cmp-pane"
        :data-pane-id="activePaneId"
        aria-label="Pane"
        data-test="claude-mod-pane"
      >
        <div class="cmp-pane-head">
          <span class="cmp-pane-title">{{ paneTitle }}</span>
          <span class="cmp-pane-id">{{ activePaneId }}</span>
        </div>
        <div class="cmp-pane-body">
          <ClaudeModTreeRenderer
            v-if="snapshot.pane !== null"
            :tree="snapshot.pane"
            :layout="resolvedLayout"
            @press="onPanePress"
            @input="onPaneInput"
            @select="onPaneSelect"
          />
          <div v-else class="cmp-empty" data-test="claude-mod-pane-empty">
            {{ text("Pane is not attached yet.", "Pane 尚未挂载。") }}
          </div>
        </div>
      </section>
    </div>

    <div v-else class="cmp-empty cmp-loading" data-test="claude-mod-loading">
      {{ loading ? text("Loading pane state…", "正在读取 Pane 状态…") : text("Waiting for the experiment bridge.", "等待实验桥接连接。") }}
    </div>
  </aside>
</template>

<style scoped>
.claude-mod-pane-panel {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border-left: 1px solid var(--hairline);
  background: var(--surface);
  color: var(--fg);
  font-size: 0.8125rem;
}
.claude-mod-pane-panel.is-dock {
  flex: 0 0 min(420px, 38vw);
  width: min(420px, 38vw);
}
.claude-mod-pane-panel.is-inline {
  flex: 0 0 auto;
  width: 100%;
  border-top: 1px solid var(--hairline);
  border-left: 0;
}
.cmp-header {
  display: flex;
  min-height: 2.75rem;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0 0.75rem;
  border-bottom: 1px solid var(--hairline);
}
.cmp-heading {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.4375rem;
}
.cmp-status-dot {
  width: 0.4375rem;
  height: 0.4375rem;
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--fg-faint);
}
.cmp-status-dot.is-on { background: var(--success); }
.cmp-title {
  overflow: hidden;
  font-size: 0.8125rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmp-badge {
  padding: 0.0625rem 0.3125rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.5625rem;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.cmp-header-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 0.5rem;
}
.cmp-connection {
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.cmp-refresh,
.cmp-retry {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--r-btn, 7px);
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.cmp-refresh:hover,
.cmp-retry:hover { background: var(--fill-hover); }
.cmp-refresh:disabled { cursor: default; opacity: 0.55; }
.cmp-refresh:focus-visible,
.cmp-retry:focus-visible { outline: 2px solid var(--focus, var(--fg)); outline-offset: 2px; }
.cmp-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--raised);
  color: var(--danger);
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}
.cmp-content {
  display: flex;
  min-height: 0;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 0.75rem;
  overflow-y: auto;
  padding: 0.75rem;
}
.cmp-meta {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-faint);
  font-family: var(--font-mono);
  font-size: 0.625rem;
}
.cmp-section {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 0.5rem;
}
.cmp-section-label {
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.cmp-above {
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card, 10px);
  background: var(--bg);
}
.cmp-pane {
  flex: 1 1 auto;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card, 10px);
  background: var(--bg);
}
.cmp-pane-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--hairline);
}
.cmp-pane-title { font-weight: 600; }
.cmp-pane-id {
  color: var(--fg-faint);
  font-family: var(--font-mono);
  font-size: 0.625rem;
}
.cmp-pane-body {
  min-height: 0;
  overflow-y: auto;
  padding: 0.75rem;
}
.cmp-empty {
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.cmp-loading { padding: 1rem 0.75rem; }
@media (max-width: 760px) {
  .claude-mod-pane-panel.is-dock {
    width: 100%;
    flex-basis: auto;
  }
}
</style>
