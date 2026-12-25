<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ChannelStatusRow, ChannelStatusSnapshot } from "@ganglion/xacpx-relay-protocol";
import { useLocaleStore } from "../../stores/locale";
import type { ThreadEngine } from "../../thread/store";
import type { RpcRouting } from "../../thread/transport";
import UiButton from "../UiButton.vue";
import {
  groupChannelRows,
  type ChannelRowView,
} from "../../settings/channel-status-view";

/**
 * 消息渠道 (IM-031): the target machine's real `plugin.channel_status.list`
 * snapshot, one row per account, IM-013 v1.2 first-hit priorities. This
 * surface is read-only by design this wave: credential saving, account
 * enable/disable and verification writes stay behind their own confirmed
 * capability + permission (IM-030 paused), so no write button renders —
 * only the honest read-only hint the priority table prescribes. The one
 * action that already exists end-to-end ("go install") hands off to the
 * Discover segment when the package is missing.
 */
const props = defineProps<{
  store: ThreadEngine;
  instanceId?: string;
  relay?: boolean;
}>();
const emit = defineEmits<{ gotoDiscover: [channelType: string] }>();
const locale = useLocaleStore();
const zh = computed(() => locale.locale.startsWith("zh"));

const copy = computed(() => ({
  title: zh.value ? "消息渠道" : "Message channels",
  hint: zh.value
    ? "按账号显示这台机器的安装、配置、验证与实际连接状态。状态只来自真实观测，未观测保持未知。"
    : "Per-account install, config, verification and observed connection facts on this machine. Unknown stays unknown until observed.",
  loading: zh.value ? "加载中…" : "Loading…",
  failed: zh.value ? "无法加载渠道状态。" : "Could not load channel status.",
  retry: zh.value ? "重试" : "Retry",
  refresh: zh.value ? "刷新" : "Refresh",
  pickMachine: zh.value ? "先选择一台机器，再查看它的渠道状态。" : "Pick a machine first, then view its channel status.",
  empty: zh.value ? "还没有任何消息渠道。" : "No message channels yet.",
  goDiscover: zh.value ? "去发现与安装" : "Go to Discover & install",
  defaultAccount: zh.value ? "默认账号" : "Default account",
  notInstalled: zh.value ? "未安装" : "Not installed",
  loadFailed: zh.value ? "加载失败" : "Load failed",
  disabled: zh.value ? "已停用" : "Disabled",
  configUnknown: zh.value ? "配置状态未知" : "Config status unknown",
  notConfigured: zh.value ? "未配置" : "Not configured",
  connected: zh.value ? "已连接" : "Connected",
  verifyFailed: zh.value ? "验证失败" : "Verification failed",
  reconnecting: zh.value ? "重连中" : "Reconnecting",
  disconnected: zh.value ? "已断开" : "Disconnected",
  conflict: zh.value ? "冲突" : "Conflict",
  verified: zh.value ? "验证通过" : "Verified",
  unverified: zh.value ? "未验证" : "Unverified",
  configured: zh.value ? "已配置" : "Configured",
  unconfigured: zh.value ? "未配置" : "Not configured",
  connectionUnknown: zh.value ? "连接状态未知" : "Connection status unknown",
  notYetVerified: zh.value ? "尚未手工验证" : "Not manually verified yet",
  verifiedAt: zh.value ? "上次验证" : "Last verified",
  retryAt: zh.value ? "约于此时重试" : "Retry around",
  hintConfigUnknown: zh.value ? "暂时无法确认配置，请稍后刷新状态" : "Config cannot be confirmed yet; refresh status shortly.",
  hintEnablePermission: zh.value ? "启用需目标机器权限确认" : "Enabling needs the target machine's permission confirmed.",
  hintReverifyPermission: zh.value ? "重新验证需目标机器权限确认" : "Re-verification needs the target machine's permission confirmed.",
  hintNotConfigured: zh.value ? "尚未配置。完成配置后，再确认是否启用。" : "Not configured yet. Finish configuring, then confirm whether to enable.",
  channelErrorTitle: zh.value ? "渠道级启动失败（与账号验证分开）" : "Channel-level start failure (separate from account verification)",
  channelErrorBody: (code: string) => zh.value
    ? `最近一次启动失败码 ${code}，只说明渠道启动层失败，不代表此账号鉴权失败。`
    : `Latest start failure code ${code} means the channel failed to start; it does not mean this account failed authentication.`,
  weixinCliTitle: zh.value ? "在目标机器终端登录" : "Sign in from the target machine's terminal",
  weixinCliBody: zh.value
    ? "Web 与 Relay 不提供扫码。请在目标机器的终端运行以下命令，用微信扫码完成登录；登录完成后刷新状态，连接状态只在后端观测到真实事件时点亮。"
    : "Web and Relay offer no QR sign-in. Run this command in the target machine's terminal and scan with WeChat; refresh afterwards — connection lights only when the backend observes a real event.",
  weixinCopied: zh.value ? "命令已复制到剪贴板（仅命令本身，不含任何密钥）。" : "Command copied (the command itself only, no secrets).",
  copyCommand: zh.value ? "复制命令" : "Copy command",
  relayBoundary: zh.value ? "实例连接：通过中继把请求送到目标机器；不在这里配置账号。" : "Instance link: relays requests to the target machine; no accounts are configured here.",
  webBoundary: zh.value ? "本地工作台：本机界面通道；不在这里配置账号。" : "Local workbench: this device's UI channel; no accounts are configured here.",
}));

let disposed = false;
let epoch = 0;
const loading = ref(false);
const failed = ref(false);
const snapshot = ref<ChannelStatusSnapshot | null>(null);
const copiedWeixin = ref(false);

function routing(): RpcRouting | undefined {
  if (!props.relay) return undefined;
  const id = props.instanceId?.trim();
  return id ? { instanceId: id } : undefined;
}
const needsMachine = computed(() => props.relay === true && !props.instanceId?.trim());

async function load(): Promise<void> {
  const current = ++epoch;
  const route = routing();
  // Relay without a picked machine: zero probes by contract.
  if (props.relay && !route) {
    snapshot.value = null;
    loading.value = false;
    failed.value = false;
    return;
  }
  const target = route?.instanceId ?? "";
  loading.value = true;
  failed.value = false;
  try {
    const result = await props.store.rpc<ChannelStatusSnapshot>("plugin.channel_status.list", {}, route);
    // A late reply for a machine already left is dropped whole: it must
    // never paint the previous machine's rows under the new one's name.
    if (!disposed && current === epoch && target === (routing()?.instanceId ?? "")) {
      snapshot.value = result;
    }
  } catch {
    if (!disposed && current === epoch) failed.value = true;
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}
watch(() => [props.relay === true, props.instanceId?.trim() ?? ""] as const, () => { void load(); }, { immediate: true });
onBeforeUnmount(() => { disposed = true; epoch += 1; });

const groups = computed(() => (snapshot.value ? groupChannelRows(snapshot.value) : []));
const channelErrors = computed(() => Object.entries(snapshot.value?.channelErrors ?? {}));

function rowTestId(type: string, accountId: string | null): string {
  return accountId ? `channel-row-${type}-${accountId}` : `channel-row-${type}`;
}
function headline(view: ChannelRowView): string {
  return copy.value[view.headlineKey];
}
function toneClass(tone: ChannelRowView["tone"]): string {
  return `channel-pill channel-pill--${tone}`;
}
function fmtTime(at: number): string {
  return new Date(at).toLocaleString(locale.locale);
}
/** Secondary facts as small text, composed from raw facts only. */
function metaText(row: ChannelStatusRow, view: ChannelRowView): string {
  const parts: string[] = [];
  parts.push(row.configured === null ? copy.value.configUnknown : row.configured ? copy.value.configured : copy.value.unconfigured);
  if (row.verification.state === "unverified") {
    parts.push(view.priority === "connected" ? copy.value.notYetVerified : copy.value.unverified);
  } else if (row.verification.state === "failed") {
    parts.push(`${copy.value.verifyFailed} · ${row.verification.errorCode}`);
  } else {
    parts.push(`${copy.value.verifiedAt} ${fmtTime(row.verification.verifiedAt)}`);
  }
  if (row.connection.state === "unknown") parts.push(copy.value.connectionUnknown);
  else if (row.connection.state !== "connected") {
    const label = copy.value[row.connection.state];
    const code = "errorCode" in row.connection && row.connection.errorCode ? ` · ${row.connection.errorCode}` : "";
    const retry = "retryAt" in row.connection && row.connection.retryAt !== undefined ? ` · ${copy.value.retryAt} ${fmtTime(row.connection.retryAt)}` : "";
    parts.push(`${label}${code}${retry}`);
  }
  return parts.join(" · ");
}
/** The single read-only hint for priorities that would otherwise want a
 *  write button. Rendered as text, never as a disabled fake button. */
function hintText(row: ChannelStatusRow, view: ChannelRowView): string | null {
  switch (view.priority) {
    case "disabled":
      if (row.configured === null) return copy.value.hintConfigUnknown;
      if (row.configured === false) return copy.value.hintNotConfigured;
      return copy.value.hintEnablePermission;
    case "config_unknown": return copy.value.hintConfigUnknown;
    case "not_configured": return copy.value.hintNotConfigured;
    case "verify_failed": return copy.value.hintReverifyPermission;
    default: return null;
  }
}
async function copyWeixin(): Promise<void> {
  const command = "xacpx channel login weixin";
  try {
    await navigator.clipboard.writeText(command);
  } catch {
    const area = document.createElement("textarea");
    area.value = command;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); } catch { /* clipboard unavailable: keep the visible command */ }
    area.remove();
  }
  copiedWeixin.value = true;
}
</script>

<template>
  <section class="settings-card" data-test="channels-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.hint }}</p>
      </div>
      <UiButton variant="secondary" size="sm" data-test="channels-refresh" :disabled="loading || needsMachine" :busy="loading" @click="load">{{ copy.refresh }}</UiButton>
    </div>
    <p v-if="needsMachine" class="settings-note" data-test="channels-pick-machine" role="status">{{ copy.pickMachine }}</p>
    <p v-else-if="loading && !snapshot" class="settings-note" data-test="channels-loading">{{ copy.loading }}</p>
    <div v-if="failed" class="settings-inline-error" role="alert" data-test="channels-error">
      <span>{{ copy.failed }}</span>
      <UiButton variant="secondary" size="sm" data-test="channels-retry" :disabled="loading" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <template v-if="snapshot">
      <div v-for="([type, failure]) in channelErrors" :key="type" class="channel-error" role="alert" :data-test="`channel-error-${type}`">
        <span class="block text-xs font-semibold text-danger-text">{{ copy.channelErrorTitle }} · {{ type }}</span>
        <span class="block text-xs text-fg-muted">{{ copy.channelErrorBody(failure.code) }}</span>
      </div>
      <p v-if="!groups.length && !failed" class="settings-note" data-test="channels-empty" role="status">
        <span>{{ copy.empty }}</span>
        <UiButton variant="secondary" size="sm" data-test="channels-empty-discover" @click="emit('gotoDiscover', '')">{{ copy.goDiscover }}</UiButton>
      </p>
      <div v-for="group in groups" :key="group.type" class="channel-group" :data-test="`channel-group-${group.type}`">
        <p v-if="group.boundary" class="channel-boundary" :data-test="`channel-boundary-${group.type}`">
          {{ group.type === 'relay' ? copy.relayBoundary : copy.webBoundary }}
        </p>
        <ul v-else class="settings-list">
          <li v-for="{ row, view } in group.rows" :key="row.accountId ?? ''" class="settings-row" :data-test="rowTestId(row.type, row.accountId)">
            <span class="min-w-0">
              <span class="block truncate text-sm text-fg" :title="row.type">
                {{ row.accountId ?? `${row.type} · ${copy.defaultAccount}` }}
              </span>
              <span v-if="view" class="mt-0.5 block text-xs text-fg-muted" :data-test="`channel-meta-${row.type}-${row.accountId ?? 'default'}`">{{ metaText(row, view) }}</span>
              <span v-if="view?.code && (view.priority === 'verify_failed' || view.priority === 'connection_abnormal')" class="block text-xs text-fg-muted" :data-test="`channel-code-${row.type}-${row.accountId ?? 'default'}`">{{ view.code }}</span>
              <span v-if="view && hintText(row, view)" class="mt-0.5 block text-xs text-fg-muted" :data-test="`channel-hint-${row.type}-${row.accountId ?? 'default'}`">{{ hintText(row, view) }}</span>
              <span v-if="row.type === 'weixin'" class="mt-1 block" :data-test="`channel-weixin-${row.accountId ?? 'default'}`">
                <span class="block text-xs text-fg-muted">{{ copy.weixinCliBody }}</span>
                <span class="mt-1 flex flex-wrap items-center gap-2">
                  <code class="channel-cli">xacpx channel login weixin</code>
                  <UiButton variant="secondary" size="sm" :data-test="`channel-weixin-copy-${row.accountId ?? 'default'}`" @click="copyWeixin">{{ copy.copyCommand }}</UiButton>
                </span>
                <span v-if="copiedWeixin" class="mt-0.5 block text-xs text-fg-muted" role="status">{{ copy.weixinCopied }}</span>
              </span>
            </span>
            <span class="flex shrink-0 items-center gap-2">
              <UiButton
                v-if="view?.priority === 'not_installed'"
                variant="secondary" size="sm"
                :data-test="`channel-goto-discover-${row.type}-${row.accountId ?? 'default'}`"
                @click="emit('gotoDiscover', row.type)"
              >{{ copy.goDiscover }}</UiButton>
              <span v-if="view" :class="toneClass(view.tone)" :data-test="`channel-pill-${row.type}-${row.accountId ?? 'default'}`">{{ headline(view) }}</span>
            </span>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style scoped>
.channel-pill { display: inline-flex; align-items: center; min-height: 1.5rem; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 600; white-space: nowrap; background: rgb(var(--c-accent-soft)); color: rgb(var(--c-accent-text)); }
.channel-pill--neutral { background: rgb(var(--c-fg) / 0.08); color: rgb(var(--c-fg-muted)); }
.channel-pill--danger { background: rgb(var(--c-danger-text) / 0.12); color: rgb(var(--c-danger-text)); }
.channel-pill--warn { background: rgb(var(--c-warn) / 0.14); color: rgb(var(--c-fg)); }
.channel-pill--success { background: rgb(var(--c-run) / 0.14); color: rgb(var(--c-fg)); }
.channel-error { border-top: 1px solid rgb(var(--hairline)); padding: 0.625rem 1rem; }
.channel-group { border-top: 1px solid rgb(var(--hairline)); }
.channel-boundary { padding: 0.75rem 1rem; font-size: 0.75rem; color: rgb(var(--c-fg-muted)); }
.channel-cli { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.75rem; background: rgb(var(--c-fg) / 0.08); border-radius: 0.375rem; padding: 0.25rem 0.5rem; color: rgb(var(--c-fg)); overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) { .channel-pill { transition: none; } }
</style>
