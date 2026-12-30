<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import type {
  ChannelStatusRow,
  ChannelStatusSnapshot,
  ChannelVerifyOutcomeKind,
} from "@ganglion/xacpx-relay-protocol";
import { useLocaleStore } from "../../stores/locale";
import type { ThreadEngine } from "../../thread/store";
import type { RpcRouting } from "../../thread/transport";
import UiButton from "../UiButton.vue";
import UiSwitch from "../UiSwitch.vue";
import {
  canConfigureCredentials,
  canToggleEnabled,
  canVerify,
  credentialFieldsFor,
  groupChannelRows,
  saveErrorKey,
  toggleErrorKey,
  verifyOutcomeKey,
  type ChannelRowView,
} from "../../settings/channel-status-view";

/**
 * 消息渠道 (IM-031 read surface + IM-055 write closure): the target
 * machine's real `plugin.channel_status.list` snapshot, one row per
 * account, IM-013 v1.2 first-hit priorities. Write controls render only
 * where the snapshot proves the capability (installed IM channels;
 * credential forms for feishu/discord/yuanbao, switches for the four IM
 * channels, explicit verify for enabled+configured feishu/discord) and
 * every write goes to that same machine through the existing transport.
 * Secrets live only in the draft refs below: password inputs, never
 * prefilled, cleared on success, machine switch, or unmount.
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
    ? "按账号显示这台机器的安装、配置、验证与实际连接状态。状态只来自真实观测，未观测保持未知。配置、启停与验证都只作用于当前所选机器，重启服务后生效。"
    : "Per-account install, config, verification and observed connection facts on this machine. Unknown stays unknown until observed. Configure, toggle and verify act on the picked machine only and take effect after a service restart.",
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
  // --- credentials (IM-055) ---
  configure: zh.value ? "配置凭据" : "Configure credentials",
  closeForm: zh.value ? "收起" : "Close",
  saveCredentials: zh.value ? "保存凭据" : "Save credentials",
  saving: zh.value ? "保存中…" : "Saving…",
  keepExisting: zh.value ? "留空保持现有值" : "Leave blank to keep the current value",
  fieldLabels: {
    appId: zh.value ? "应用 ID" : "App ID",
    appSecret: zh.value ? "应用密钥" : "App secret",
    token: zh.value ? "Token" : "Token",
    applicationId: zh.value ? "应用 ID（可选）" : "Application ID (optional)",
    appKey: zh.value ? "AppKey" : "AppKey",
    botId: zh.value ? "Bot ID（可选）" : "Bot ID (optional)",
  } as Record<string, string>,
  noChanges: zh.value ? "没有需要保存的更改：请填写要更新的字段，留空字段保持现有值。" : "Nothing to save: fill in a field to update it; blank fields keep their current values.",
  savedNew: zh.value ? "凭据已保存（默认停用），确认后可手动启用。" : "Credentials saved (disabled by default); enable manually once confirmed.",
  savedUpdated: zh.value ? "凭据已保存。渠道启用状态保持不变。" : "Credentials saved. The enabled state is unchanged.",
  savedUnchanged: zh.value ? "凭据未变更。" : "Credentials unchanged.",
  saveErrors: {
    unsupported: zh.value ? "此渠道不能在这里保存凭据。请使用该渠道的官方配置方式。" : "Credentials cannot be saved here for this channel. Use its official setup path.",
    invalidAccount: zh.value ? "账号不存在或无法确定默认账号。请刷新状态后重试。" : "That account does not exist or no default account can be resolved. Refresh and retry.",
    invalidCredentials: zh.value ? "凭据不完整或格式不正确：请检查必填字段后重新填写密钥再保存。" : "Credentials are incomplete or malformed: check the required fields, re-enter the secret, and save again.",
    invalidConfig: zh.value ? "凭据与渠道现有配置冲突，保存未生效。请检查字段后重试。" : "These credentials conflict with the channel's current config; nothing was saved. Check the fields and retry.",
    writeFailed: zh.value ? "保存失败，配置未写入。请稍后重试。" : "Save failed; nothing was written. Try again shortly.",
    unavailable: zh.value ? "此机器尚未提供凭据保存能力，暂时无法保存。请升级目标机器服务后再试。" : "This machine does not offer credential saving yet. Upgrade its service, then retry.",
  } as Record<string, string>,
  // --- enable/disable switch (IM-055) ---
  switchAccountLabel: zh.value ? "启用此账号" : "Enable this account",
  switchChannelLabel: zh.value ? "启用此渠道" : "Enable this channel",
  configUpdatedRestart: zh.value ? "配置已更新，重启服务后生效（未自动重启或删凭据）。" : "Configuration updated; it takes effect after a service restart (nothing auto-restarted, no credentials deleted).",
  toggleErrors: {
    unsupported: zh.value ? "此渠道不支持启停开关。" : "This channel has no enable switch.",
    channelNotFound: zh.value ? "找不到这个渠道，请刷新状态后重试。" : "Channel not found. Refresh status and retry.",
    invalidAccount: zh.value ? "账号不存在或无法确定默认账号，请刷新后重试。" : "That account does not exist or no default can be resolved. Refresh and retry.",
    accountNotFound: zh.value ? "找不到这个账号，请刷新状态后重试。" : "Account not found. Refresh status and retry.",
    notConfigured: zh.value ? "尚未配置，不能启用。请先完成凭据配置（微信请先在终端完成登录配对），再启用。" : "Not configured yet, so it cannot be enabled. Finish credential setup first (for Weixin, pair it in the terminal first), then enable.",
    invalidConfig: zh.value ? "配置不完整，无法启用：请确保至少有一个账号已配置并启用，再启用渠道。" : "Config is incomplete, so it cannot be enabled: make sure at least one account is configured and enabled, then enable the channel.",
    lastEnabledChannel: zh.value ? "不能停用：必须保留至少一个已启用的渠道或账号，避免失联。" : "Cannot disable: at least one enabled channel or account must stay on so you do not lose contact.",
    lastEnabledAccount: zh.value ? "不能停用：必须保留至少一个已启用的渠道或账号，避免失联。" : "Cannot disable: at least one enabled channel or account must stay on so you do not lose contact.",
    writeFailed: zh.value ? "更新失败，配置未写入。请稍后重试。" : "Update failed; nothing was written. Try again shortly.",
    unavailable: zh.value ? "此机器尚未提供启停能力，暂时无法切换。请升级目标机器服务后再试。" : "This machine does not offer enable/disable yet. Upgrade its service, then retry.",
  } as Record<string, string>,
  // --- explicit verify (IM-055) ---
  verifyCredentials: zh.value ? "验证凭据" : "Verify credentials",
  verifying: zh.value ? "验证中…" : "Verifying…",
  cancelVerify: zh.value ? "取消" : "Cancel",
  verifyResults: {
    verified: zh.value ? "验证通过：凭据可以鉴权（连接状态仍以实际观测为准）。" : "Verified: these credentials authenticate (connection still follows real observation).",
    authRejected: zh.value ? "验证失败：凭据被拒绝，请检查后重新保存再验证。" : "Verification failed: the credentials were rejected. Fix and save them, then verify again.",
    timeout: zh.value ? "验证超时：未能在时限内确认凭据，请稍后重试。" : "Verification timed out before the credentials could be confirmed. Retry shortly.",
    networkUnreachable: zh.value ? "无法连接验证服务：网络不可达，请稍后重试。" : "Verification service unreachable: network error. Retry shortly.",
    cancelled: zh.value ? "已取消验证：上次验证结论保持不变。" : "Verification cancelled: the previous verdict is unchanged.",
    unsupported: zh.value ? "此渠道不支持在这里验证凭据。" : "This channel cannot be verified from here.",
    disabled: zh.value ? "账号已停用，不能验证。请先启用后再验证。" : "This account is disabled and cannot be verified. Enable it first.",
    notConfigured: zh.value ? "尚未配置凭据，不能验证。请先保存凭据。" : "No credentials are saved yet, so there is nothing to verify. Save credentials first.",
    accountRequired: zh.value ? "此渠道有多个账号，请指定账号后验证。" : "This channel has multiple accounts; specify one to verify.",
    unavailable: zh.value ? "此机器尚未提供验证能力，暂时无法验证。请升级目标机器服务后再试。" : "This machine does not offer verification yet. Upgrade its service, then retry.",
  } as Record<string, string>,
}));

let disposed = false;
// IM-059: two clocks, two jobs. loadEpoch bumps on every load() and only
// guards stale list replies; machineEpoch bumps only when the machine
// changes (resetMachineScopedState) or on unmount, and guards write
// continuations. A post-write refresh bumps loadEpoch alone, so it can
// never strand a settled write's busy flag.
let loadEpoch = 0;
let machineEpoch = 0;
const root = ref<HTMLElement | null>(null);
const loading = ref(false);
const failed = ref(false);
const snapshot = ref<ChannelStatusSnapshot | null>(null);
const copiedWeixin = ref<string | null>(null);

// --- credential drafts: one sparse form per (type, accountLabel) row.
// A draft is created only when the form opens; secrets are cleared on
// success and on machine change, never rendered back from the snapshot.
interface CredentialDraft { values: Record<string, string>; }
const drafts = reactive(new Map<string, CredentialDraft>());
const openForms = reactive(new Set<string>());
const saveBusy = reactive(new Set<string>());
const saveError = reactive(new Map<string, string>());
const saveHint = reactive(new Map<string, string>());
const saveSuccess = reactive(new Map<string, string>());

// --- switch state: optimistic intent + per-row busy/error.
const switchBusy = reactive(new Set<string>());
const switchError = reactive(new Map<string, string>());
const switchSuccess = reactive(new Map<string, string>());
const switchIntent = reactive(new Map<string, boolean>());

// --- explicit verify: one in-flight probe per row.
interface VerifyFlight { operationId: string; target: string; }
const verifyFlights = reactive(new Map<string, VerifyFlight>());
const verifyBusy = reactive(new Set<string>());
const verifyResult = reactive(new Map<string, { key: string; tone: "ok" | "err" | "neutral" }>());

function rowKey(type: string, accountId: string | null): string {
  return accountId ? `${type}:${accountId}` : type;
}
function opKey(row: ChannelStatusRow): string { return rowKey(row.type, row.accountId); }
function accountLabel(row: ChannelStatusRow): string {
  return row.accountId ?? "default";
}
function routing(): RpcRouting | undefined {
  if (!props.relay) return undefined;
  const id = props.instanceId?.trim();
  return id ? { instanceId: id } : undefined;
}
const needsMachine = computed(() => props.relay === true && !props.instanceId?.trim());

function currentTarget(): string { return routing()?.instanceId ?? ""; }

/** Machine change (or unmount): every unsubmitted secret, copied hint,
 *  switch/verify feedback and in-flight handle for the OLD machine is
 *  dropped, and in-flight verifies are cancelled on that machine first
 *  (fire-and-forget against the captured old route — their late replies
 *  are discarded by the machineEpoch/target guards below).
 */
function resetMachineScopedState(cancelFlights: boolean): void {
  machineEpoch += 1;
  const flights = [...verifyFlights.entries()];
  drafts.clear();
  openForms.clear();
  saveBusy.clear();
  saveError.clear();
  saveHint.clear();
  saveSuccess.clear();
  switchBusy.clear();
  switchError.clear();
  switchSuccess.clear();
  switchIntent.clear();
  verifyBusy.clear();
  verifyResult.clear();
  verifyFlights.clear();
  copiedWeixin.value = null;
  if (!cancelFlights) return;
  for (const [key, flight] of flights) {
    const [type, accountId] = [key.split(":")[0], key.includes(":") ? key.slice(key.indexOf(":") + 1) : undefined];
    void props.store.rpc("plugin.channel_status.cancel", {
      type,
      ...(accountId ? { accountId } : {}),
      operationId: flight.operationId,
    }, flight.target ? { instanceId: flight.target } : undefined).catch(() => { /* host may lack cancel; nothing else to do */ });
  }
}

let lastTarget = currentTarget();
let firstLoad = true;

async function load(options?: { clearFeedback?: boolean }): Promise<void> {
  const current = ++loadEpoch;
  // An explicit user refresh drops stale success/hint copy; the internal
  // refresh after a write (no options) keeps the feedback just earned.
  if (options?.clearFeedback) {
    saveSuccess.clear();
    switchSuccess.clear();
    saveHint.clear();
  }
  const route = routing();
  const target = route?.instanceId ?? "";
  // Machine change: drafts and hints of the previous machine die first,
  // before any new snapshot can render under the new name.
  if (!firstLoad && target !== lastTarget) resetMachineScopedState(true);
  firstLoad = false;
  lastTarget = target;
  // Relay without a picked machine: zero probes by contract.
  if (props.relay && !route) {
    snapshot.value = null;
    loading.value = false;
    failed.value = false;
    return;
  }
  loading.value = true;
  failed.value = false;
  try {
    const result = await props.store.rpc<ChannelStatusSnapshot>("plugin.channel_status.list", {}, route);
    // A late reply for a machine already left is dropped whole: it must
    // never paint the previous machine's rows under the new one's name.
    if (!disposed && current === loadEpoch && target === currentTarget()) {
      snapshot.value = result;
    }
  } catch {
    if (!disposed && current === loadEpoch && target === currentTarget()) failed.value = true;
  } finally {
    if (!disposed && current === loadEpoch && target === currentTarget()) loading.value = false;
  }
}
function refresh(): void {
  void load({ clearFeedback: true });
}
watch(() => [props.relay === true, props.instanceId?.trim() ?? ""] as const, () => { void load(); }, { immediate: true });
onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
  resetMachineScopedState(true);
});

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
 *  write button. Rendered as text, never as a disabled fake button.
 *  With real write controls landed (IM-055), rows that can be configured,
 *  toggled or verified carry those controls instead of a permission hint;
 *  the hint remains only where no control exists (config unknown). */
function hintText(row: ChannelStatusRow, view: ChannelRowView): string | null {
  if (canConfigureCredentials(row) || canToggleEnabled(row) || canVerify(row)) return null;
  switch (view.priority) {
    case "disabled":
      if (row.configured === null) return copy.value.hintConfigUnknown;
      if (row.configured === false) return copy.value.hintNotConfigured;
      return copy.value.hintConfigUnknown;
    case "config_unknown": return copy.value.hintConfigUnknown;
    case "not_configured": return copy.value.hintNotConfigured;
    default: return null;
  }
}
async function copyWeixin(accountId: string | null): Promise<void> {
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
  copiedWeixin.value = rowKey("weixin", accountId);
}

// --- credentials -------------------------------------------------------
function draftFor(row: ChannelStatusRow): CredentialDraft {
  const key = opKey(row);
  let draft = drafts.get(key);
  if (!draft) {
    draft = { values: {} };
    for (const field of credentialFieldsFor(row.type)) draft.values[field.key] = "";
    drafts.set(key, draft);
  }
  return draft;
}
function toggleForm(row: ChannelStatusRow): void {
  const key = opKey(row);
  draftFor(row);
  if (openForms.has(key)) openForms.delete(key);
  else openForms.add(key);
}
function clearDraftSecrets(row: ChannelStatusRow): void {
  const draft = drafts.get(opKey(row));
  if (!draft) return;
  for (const field of credentialFieldsFor(row.type)) {
    if (field.secret) draft.values[field.key] = "";
  }
}
function clearDraftAll(row: ChannelStatusRow): void {
  const draft = drafts.get(opKey(row));
  if (!draft) return;
  for (const field of credentialFieldsFor(row.type)) draft.values[field.key] = "";
}
async function saveCredentials(row: ChannelStatusRow): Promise<void> {
  const key = opKey(row);
  if (saveBusy.has(key)) return; // double-submit guard
  const myMachineEpoch = machineEpoch;
  const target = currentTarget();
  const draft = draftFor(row);
  const credentials: Record<string, string> = {};
  for (const field of credentialFieldsFor(row.type)) {
    const value = draft.values[field.key] ?? "";
    if (value !== "") credentials[field.key] = value;
  }
  saveError.delete(key);
  saveHint.delete(key);
  saveSuccess.delete(key);
  if (!Object.keys(credentials).length) {
    saveHint.set(key, copy.value.noChanges);
    return;
  }
  saveBusy.add(key);
  try {
    const result = await props.store.rpc<{ ok: boolean; changed?: boolean; channelCreated?: boolean; accountCreated?: boolean; errorCode?: string }>(
      "plugin.channel_status.save_credentials",
      {
        type: row.type,
        ...(row.accountId ? { accountId: row.accountId } : {}),
        credentials,
      },
      routing(),
    );
    // Machine changed (or unmounted) while saving: drop the result and any
    // feedback for the old machine whole.
    if (disposed || myMachineEpoch !== machineEpoch || target !== currentTarget()) return;
    if (result.ok) {
      clearDraftAll(row);
      const message = result.changed === false
        ? copy.value.savedUnchanged
        : result.channelCreated || result.accountCreated
          ? copy.value.savedNew
          : copy.value.savedUpdated;
      saveSuccess.set(key, message);
      await load();
    } else {
      clearDraftSecrets(row);
      saveError.set(key, copy.value.saveErrors[saveErrorKey(result.errorCode)] ?? copy.value.saveErrors.unavailable);
      await nextTick();
      focusFirstField(row);
    }
  } catch {
    if (disposed || myMachineEpoch !== machineEpoch || target !== currentTarget()) return;
    clearDraftSecrets(row);
    saveError.set(key, copy.value.saveErrors.unavailable);
    await nextTick();
    focusFirstField(row);
  } finally {
    if (!disposed && myMachineEpoch === machineEpoch && target === currentTarget()) saveBusy.delete(key);
  }
}
function focusFirstField(row: ChannelStatusRow): void {
  const label = accountLabel(row);
  // IM-059 P3: scope to this section — a document-wide query could land
  // on another mount's field with the same test ids.
  const scope = root.value;
  const el = scope?.querySelector<HTMLElement>(`[data-test="credential-${credentialFieldsFor(row.type)[0]?.key}-${row.type}-${label}"]`)
    ?? scope?.querySelector<HTMLElement>(`[data-test="channel-save-error-${row.type}-${label}"]`);
  el?.focus();
}

// --- enable/disable switch --------------------------------------------
function switchChecked(row: ChannelStatusRow): boolean {
  const intent = switchIntent.get(opKey(row));
  return intent !== undefined ? intent : row.enabled;
}
async function toggleEnabled(row: ChannelStatusRow, next: boolean): Promise<void> {
  const key = opKey(row);
  if (switchBusy.has(key)) return;
  const myMachineEpoch = machineEpoch;
  const target = currentTarget();
  switchIntent.set(key, next);
  switchBusy.add(key);
  switchError.delete(key);
  switchSuccess.delete(key);
  // IM-063 (IM-057 F1): a row's `enabled` fact is the AND of channel-level
  // and account-level bits (the daemon synthesizes it that way), so a named
  // account flip alone can be a dead end: enabling after first save leaves
  // channel.enabled off (switch stays dark, verify never appears), and
  // disabling the only account is refused as last-enabled-account with no
  // channel-level affordance. Snapshot the group before any call, then
  // chain the channel-level flip only where the AND needs it.
  const groupRows = groups.value.find((g) => g.type === row.type)?.rows ?? [];
  const channelHasEnabledRow = groupRows.some((entry) => entry.row.enabled);
  const isSingleAccountGroup = groupRows.length <= 1;
  const callSetEnabled = (input: { type: string; accountId?: string; enabled: boolean }) => props.store.rpc<{ ok: boolean; changed?: boolean; errorCode?: string }>(
    "plugin.channel_status.set_enabled",
    input,
    routing(),
  );
  const stillCurrent = (): boolean => !disposed && myMachineEpoch === machineEpoch && target === currentTarget();
  try {
    const result = await callSetEnabled({
      type: row.type,
      ...(row.accountId ? { accountId: row.accountId } : {}),
      enabled: next,
    });
    if (!stillCurrent()) return;
    if (!result.ok) {
      // Single-account disable closure: the account level refuses to drop
      // the last account, so fall back to the channel-level switch.
      if (row.accountId && !next && result.errorCode === "last-enabled-account" && isSingleAccountGroup) {
        const chanRes = await callSetEnabled({ type: row.type, enabled: false });
        if (!stillCurrent()) return;
        switchIntent.delete(key);
        if (chanRes.ok) {
          switchSuccess.set(key, copy.value.configUpdatedRestart);
          await load();
        } else {
          switchError.set(key, copy.value.toggleErrors[toggleErrorKey(chanRes.errorCode)] ?? copy.value.toggleErrors.unavailable);
        }
        return;
      }
      // Roll back the optimistic intent: the switch returns to the
      // snapshot fact and the refusal explains itself in place.
      switchIntent.delete(key);
      switchError.set(key, copy.value.toggleErrors[toggleErrorKey(result.errorCode)] ?? copy.value.toggleErrors.unavailable);
      return;
    }
    // Enable completion: when no row in the group was enabled before this
    // flip, the channel-level bit must follow or the synthesized row
    // stays off. A machine switch between the two steps discards first.
    if (row.accountId && next && !channelHasEnabledRow) {
      const chanRes = await callSetEnabled({ type: row.type, enabled: true });
      if (!stillCurrent()) return;
      if (!chanRes.ok) {
        switchIntent.delete(key);
        switchError.set(key, copy.value.toggleErrors[toggleErrorKey(chanRes.errorCode)] ?? copy.value.toggleErrors.unavailable);
        await load();
        return;
      }
    }
    switchIntent.delete(key);
    switchSuccess.set(key, copy.value.configUpdatedRestart);
    await load();
  } catch {
    if (disposed || myMachineEpoch !== machineEpoch || target !== currentTarget()) return;
    switchIntent.delete(key);
    switchError.set(key, copy.value.toggleErrors.unavailable);
  } finally {
    if (!disposed && myMachineEpoch === machineEpoch && target === currentTarget()) switchBusy.delete(key);
  }
}

// --- explicit verify + cancel -----------------------------------------
let operationCounter = 0;
function newOperationId(): string {
  operationCounter += 1;
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${operationCounter}`;
  return `verify-${random}-${operationCounter}`;
}
async function startVerify(row: ChannelStatusRow): Promise<void> {
  const key = opKey(row);
  if (verifyBusy.has(key)) return;
  const myMachineEpoch = machineEpoch;
  const target = currentTarget();
  const operationId = newOperationId();
  verifyFlights.set(key, { operationId, target });
  verifyBusy.add(key);
  verifyResult.delete(key);
  try {
    const result = await props.store.rpc<{ outcome: ChannelVerifyOutcomeKind }>(
      "plugin.channel_status.verify",
      {
        type: row.type,
        ...(row.accountId ? { accountId: row.accountId } : {}),
        operationId,
      },
      routing(),
    );
    // Late reply from an old machine: discarded, never painted here.
    if (disposed || myMachineEpoch !== machineEpoch || target !== currentTarget()) return;
    const outcomeKey = verifyOutcomeKey(result.outcome);
    verifyResult.set(key, {
      key: outcomeKey,
      tone: outcomeKey === "verified" ? "ok" : outcomeKey === "cancelled" ? "neutral" : "err",
    });
    await load();
  } catch {
    if (disposed || myMachineEpoch !== machineEpoch || target !== currentTarget()) return;
    verifyResult.set(key, { key: "unavailable", tone: "err" });
  } finally {
    // Delete only our own flight: A→B→A must not drop the new flight.
    if (verifyFlights.get(key)?.operationId === operationId) verifyFlights.delete(key);
    if (!disposed && myMachineEpoch === machineEpoch && target === currentTarget()) verifyBusy.delete(key);
  }
}
async function cancelVerify(row: ChannelStatusRow): Promise<void> {
  const key = opKey(row);
  const flight = verifyFlights.get(key);
  if (!flight || verifyResult.has(key)) return;
  try {
    await props.store.rpc(
      "plugin.channel_status.cancel",
      {
        type: row.type,
        ...(row.accountId ? { accountId: row.accountId } : {}),
        operationId: flight.operationId,
      },
      flight.target ? { instanceId: flight.target } : undefined,
    );
  } catch {
    // The verify itself settles to cancelled or its bounded timeout;
    // a failed cancel call must not strand the UI in a fake state.
  }
}
</script>

<template>
  <section ref="root" class="settings-card" data-test="channels-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.hint }}</p>
      </div>
      <UiButton variant="secondary" size="sm" data-test="channels-refresh" :disabled="loading || needsMachine" :busy="loading" @click="refresh">{{ copy.refresh }}</UiButton>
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
          <li v-for="{ row, view } in group.rows" :key="row.accountId ?? ''" class="channel-row" :data-test="rowTestId(row.type, row.accountId)">
            <div class="settings-row channel-rowmain">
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
                    <UiButton variant="secondary" size="sm" :data-test="`channel-weixin-copy-${row.accountId ?? 'default'}`" @click="copyWeixin(row.accountId)">{{ copy.copyCommand }}</UiButton>
                  </span>
                  <span v-if="copiedWeixin === rowKey('weixin', row.accountId)" class="mt-0.5 block text-xs text-fg-muted" role="status">{{ copy.weixinCopied }}</span>
                </span>
                <span v-if="switchSuccess.get(opKey(row))" class="mt-0.5 block text-xs text-fg-muted" role="status" :data-test="`channel-toggle-success-${row.type}-${row.accountId ?? 'default'}`">{{ switchSuccess.get(opKey(row)) }}</span>
                <span v-if="switchError.get(opKey(row))" class="mt-0.5 block text-xs text-danger-text" role="alert" :data-test="`channel-toggle-error-${row.type}-${row.accountId ?? 'default'}`">{{ switchError.get(opKey(row)) }}</span>
                <span v-if="verifyResult.get(opKey(row))" class="mt-0.5 block text-xs" :class="verifyResult.get(opKey(row))?.tone === 'err' ? 'text-danger-text' : 'text-fg-muted'" role="status" :data-test="`channel-verify-result-${row.type}-${row.accountId ?? 'default'}`">{{ copy.verifyResults[verifyResult.get(opKey(row))!.key] }}</span>
              </span>
              <span class="flex shrink-0 items-center gap-2">
                <UiButton
                  v-if="view?.priority === 'not_installed'"
                  variant="secondary" size="sm"
                  :data-test="`channel-goto-discover-${row.type}-${row.accountId ?? 'default'}`"
                  @click="emit('gotoDiscover', row.type)"
                >{{ copy.goDiscover }}</UiButton>
                <UiButton
                  v-if="canConfigureCredentials(row)"
                  variant="secondary" size="sm"
                  :data-test="`channel-configure-${row.type}-${row.accountId ?? 'default'}`"
                  :aria-expanded="openForms.has(opKey(row))"
                  @click="toggleForm(row)"
                >{{ copy.configure }}</UiButton>
                <UiButton
                  v-if="canVerify(row) && !verifyBusy.has(opKey(row))"
                  variant="secondary" size="sm"
                  :data-test="`channel-verify-${row.type}-${row.accountId ?? 'default'}`"
                  @click="startVerify(row)"
                >{{ copy.verifyCredentials }}</UiButton>
                <UiButton
                  v-if="verifyBusy.has(opKey(row))"
                  variant="secondary" size="sm"
                  :data-test="`channel-verify-cancel-${row.type}-${row.accountId ?? 'default'}`"
                  @click="cancelVerify(row)"
                >{{ copy.cancelVerify }}</UiButton>
                <span v-if="verifyBusy.has(opKey(row))" class="text-xs text-fg-muted" :data-test="`channel-verify-busy-${row.type}-${row.accountId ?? 'default'}`">{{ copy.verifying }}</span>
                <UiSwitch
                  v-if="canToggleEnabled(row)"
                  :test-id="`channel-enabled-${row.type}-${row.accountId ?? 'default'}`"
                  :checked="switchChecked(row)"
                  :label="row.accountId ? copy.switchAccountLabel : copy.switchChannelLabel"
                  :busy="switchBusy.has(opKey(row))"
                  :disabled="switchBusy.has(opKey(row))"
                  @toggle="toggleEnabled(row, !switchChecked(row))"
                />
                <span v-if="view" :class="toneClass(view.tone)" :data-test="`channel-pill-${row.type}-${row.accountId ?? 'default'}`">{{ headline(view) }}</span>
              </span>
            </div>
            <form
              v-if="canConfigureCredentials(row) && openForms.has(opKey(row))"
              class="channel-cred-form"
              :data-test="`credentials-form-${row.type}-${row.accountId ?? 'default'}`"
              @submit.prevent="saveCredentials(row)"
            >
              <p v-if="row.configured === true" class="text-xs text-fg-muted">{{ copy.keepExisting }}</p>
              <label v-for="field in credentialFieldsFor(row.type)" :key="field.key" class="channel-cred-field">
                <span>{{ copy.fieldLabels[field.key] ?? field.key }}</span>
                <input
                  v-model="draftFor(row).values[field.key]"
                  :type="field.secret ? 'password' : 'text'"
                  :autocomplete="field.secret ? 'off' : undefined"
                  :data-test="`credential-${field.key}-${row.type}-${row.accountId ?? 'default'}`"
                  class="channel-cred-input"
                />
              </label>
              <div class="flex flex-wrap items-center gap-2">
                <UiButton type="submit" variant="primary" size="sm" :data-test="`channel-save-${row.type}-${row.accountId ?? 'default'}`" :disabled="saveBusy.has(opKey(row))" :busy="saveBusy.has(opKey(row))">{{ copy.saveCredentials }}</UiButton>
                <span v-if="saveBusy.has(opKey(row))" class="text-xs text-fg-muted">{{ copy.saving }}</span>
              </div>
              <span v-if="saveHint.get(opKey(row))" class="block text-xs text-fg-muted" role="status" :data-test="`channel-save-hint-${row.type}-${row.accountId ?? 'default'}`">{{ saveHint.get(opKey(row)) }}</span>
              <span v-if="saveSuccess.get(opKey(row))" class="block text-xs text-fg-muted" role="status" :data-test="`channel-save-success-${row.type}-${row.accountId ?? 'default'}`">{{ saveSuccess.get(opKey(row)) }}</span>
              <span v-if="saveError.get(opKey(row))" class="block text-xs text-danger-text" role="alert" tabindex="-1" :data-test="`channel-save-error-${row.type}-${row.accountId ?? 'default'}`">{{ saveError.get(opKey(row)) }}</span>
            </form>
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
.channel-rowmain { border-bottom: 0; }
.channel-cred-form { display: grid; gap: 0.5rem; padding: 0.625rem 1rem 0.75rem; border-top: 1px solid rgb(var(--hairline)); }
.channel-cred-field { display: grid; gap: 0.25rem; font-size: 0.75rem; color: rgb(var(--c-fg-muted)); }
.channel-cred-input { min-height: 2.75rem; width: 100%; min-width: 0; border: 1px solid rgb(var(--hairline)); border-radius: 0.5rem; background: rgb(var(--c-raised)); color: rgb(var(--c-fg)); padding: 0.5rem 0.75rem; font-size: 0.875rem; }
.channel-cred-input:focus-visible { border-color: var(--border-focus); outline: none; box-shadow: none; }
@media (prefers-reduced-motion: reduce) { .channel-pill { transition: none; } }
</style>
