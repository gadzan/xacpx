<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  Plus,
  Radar,
  RadioTower,
  RefreshCw,
  SendHorizontal,
  X,
} from "lucide-vue-next";
import { isPluginUnavailable } from "../lib/bot-group-api";
import AgentNetTopology, { type TopologyPeer } from "./AgentNetTopology.vue";
import { invitationActive, invitationExpiry } from "./agent-net-view-model";
import { signalBars } from "./signal-meter";
import type { MachineSettingsRpc } from "./machine-settings-render";
import type { WorkbenchState } from "../thread/plugin-ui";

type PathPreference = "auto" | "direct-lan" | "webrtc-p2p" | "relay";

interface AgentNetPeer {
  instanceId: string;
  name?: string;
  online?: boolean;
  platform?: string;
  capabilities?: string[];
  preferredPath?: PathPreference;
  activePath?: string;
  latencyMs?: number;
  lastSeenAt?: string | number;
}

interface AgentNetStatus {
  instanceId?: string;
  onlinePeers?: number;
  totalPeers?: number;
  defaultPathPreference?: PathPreference;
  localCapabilities?: string[];
  telemetry?: Record<string, unknown>;
}

interface AgentNetInvitation {
  id: string;
  code?: string;
  token?: string;
  expiresAt?: string | number;
  createdAt?: string | number;
  revokedAt?: string;
  revoked?: boolean;
}

interface InlineResult {
  ok: boolean;
  text: string;
}

interface RowView {
  id: string;
  peer: AgentNetPeer;
  label: string;
  local: boolean;
  online: boolean;
  latencyKnown: boolean;
  latency: string;
  signal: number;
  pathText: string;
  expanded: boolean;
  probe: InlineResult | null;
  pathResult: InlineResult | null;
  messageResult: InlineResult | null;
  draft: PathPreference;
  pathDirty: boolean;
  message: string;
  saving: boolean;
  probing: boolean;
  sending: boolean;
}

const props = defineProps<{
  rpc: MachineSettingsRpc;
  store?: {
    loadRemoteInstances?: (includeOffline?: boolean) => Promise<unknown>;
    data?: { remoteInstances?: Array<{ instanceId: string; online: boolean }> };
  };
  workbenchState?: WorkbenchState;
}>();

const { t, locale } = useI18n();
const instanceId = computed(() => props.workbenchState?.activeScope?.instanceId ?? "local");

const status = ref<AgentNetStatus | null>(null);
const peers = ref<AgentNetPeer[]>([]);
const invitations = ref<AgentNetInvitation[]>([]);
const unavailable = ref(false);
const loading = ref(false);
const loadError = ref("");
const invitationError = ref("");
const invitationNotice = ref("");

const expandedPeerId = ref("");
const offlineOpen = ref<boolean | null>(null);
const invitesOpen = ref(false);
const topologyOpen = ref(false);
const defaultPathOpen = ref(false);

const probingId = ref("");
const probeResults = ref<Record<string, InlineResult>>({});
const savingPathId = ref("");
const pathDrafts = ref<Record<string, PathPreference>>({});
const pathResults = ref<Record<string, InlineResult>>({});
const messageDrafts = ref<Record<string, string>>({});
const messageSendingId = ref("");
const messageResults = ref<Record<string, InlineResult>>({});

const creatingInvitation = ref(false);
const latestInvitation = ref<AgentNetInvitation | null>(null);
const copiedKey = ref("");
const revokeConfirmId = ref("");
const revokingId = ref("");

let copyTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
let epoch = 0;
let sessionEpoch = 0;

const selfId = computed(() => status.value?.instanceId ?? instanceId.value);
const localPeer = computed(() => peers.value.find((peer) => peer.instanceId === selfId.value));
const localName = computed(() => localPeer.value?.name || t("agentNet.topologyHub"));
const onlinePeers = computed(() => peers.value.filter((peer) => peer.online === true));
const offlinePeers = computed(() => peers.value.filter((peer) => peer.online !== true));
const onlineRemoteCount = computed(() => onlinePeers.value.filter((peer) => peer.instanceId !== selfId.value).length);
const defaultPath = computed(() => status.value?.defaultPathPreference ?? "auto");

const sorted = computed(() => [...peers.value].sort(
  (a, b) => rank(a) - rank(b) || peerLabel(a).localeCompare(peerLabel(b)) || a.instanceId.localeCompare(b.instanceId),
));

const rows = computed<RowView[]>(() => sorted.value.map((peer) => {
  const id = peer.instanceId;
  const latencyKnown = typeof peer.latencyMs === "number" && Number.isFinite(peer.latencyMs);
  const draft = pathValue(peer);
  return {
    id,
    peer,
    label: peerLabel(peer),
    local: id === selfId.value,
    online: peer.online === true,
    latencyKnown,
    latency: latencyKnown ? `${Math.round(peer.latencyMs ?? 0)} ms` : "—",
    signal: signalBars(peer),
    pathText: pathLabel(peer.activePath || peer.preferredPath),
    expanded: expandedPeerId.value === id,
    probe: probeResults.value[id] ?? null,
    pathResult: pathResults.value[id] ?? null,
    messageResult: messageResults.value[id] ?? null,
    draft,
    pathDirty: draft !== (peer.preferredPath ?? "auto"),
    message: messageDrafts.value[id] ?? "",
    saving: savingPathId.value === id,
    probing: probingId.value === id,
    sending: messageSendingId.value === id,
  };
}));

const firstOfflineIndex = computed(() => rows.value.findIndex((row) => !row.online));
const offlineExpanded = computed(() => offlineOpen.value ?? onlineRemoteCount.value === 0);
/** The hub is this machine, so the ring only carries the other peers. */
const topologyPeers = computed<TopologyPeer[]>(() => sorted.value.filter((peer) => peer.instanceId !== selfId.value) as TopologyPeer[]);

const activeInvitations = computed(() => invitations.value.filter((invitation) => invitationActive(invitation)));
const historyInvitations = computed(() => activeInvitations.value.filter((invitation) => invitation.id !== latestInvitation.value?.id));
const inactiveCount = computed(() => invitations.value.length - activeInvitations.value.length);
const inviteFoldCount = computed(() => activeInvitations.value.length);
const invites = computed(() => historyInvitations.value.map((invitation) => ({
  invitation,
  id: invitation.id,
  code: invitationCode(invitation),
  expiry: expiryText(invitation),
  copied: copiedKey.value === `inv:${invitation.id}`,
  confirming: revokeConfirmId.value === invitation.id,
  revoking: revokingId.value === invitation.id,
})));
const latest = computed(() => {
  const invitation = latestInvitation.value;
  if (!invitation) return null;
  return {
    code: invitationCode(invitation),
    expiry: expiryText(invitation),
    copied: copiedKey.value === "latest",
  };
});

function rank(peer: AgentNetPeer): number {
  if (peer.instanceId === selfId.value) return 0;
  return peer.online === true ? 1 : 2;
}

/** Never a raw UUID: fall back to the platform, then an 8-char id prefix. */
function peerLabel(peer: AgentNetPeer): string {
  return peer.name || peer.platform || shortId(peer.instanceId);
}

function shortId(value: string): string {
  return value.slice(0, 8);
}

function pathLabel(path?: string): string {
  if (path === "direct-lan" || path === "lan") return t("agentNet.pathLan");
  if (path === "webrtc-p2p" || path === "webrtc" || path === "p2p") return t("agentNet.pathP2p");
  if (path === "relay") return t("agentNet.pathRelay");
  return t("agentNet.pathAuto");
}

function pathValue(peer: AgentNetPeer): PathPreference {
  return pathDrafts.value[peer.instanceId] ?? peer.preferredPath ?? "auto";
}

function invitationCode(invitation: AgentNetInvitation): string {
  return invitation.code || invitation.token || "";
}

function expiryText(invitation: AgentNetInvitation): string {
  const expiry = invitationExpiry(invitation);
  if (expiry.kind === "expired") return t("agentNet.expired");
  if (expiry.kind === "hours") return t("agentNet.expiresInHours", { count: expiry.hours });
  if (expiry.kind === "date") {
    return t("agentNet.expiresAt", {
      time: new Intl.DateTimeFormat(locale.value, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(expiry.at)),
    });
  }
  return "";
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function load(): Promise<void> {
  const current = ++epoch;
  loading.value = true;
  loadError.value = "";
  try {
    const [nextStatus, nextPeers, nextInvitations] = await Promise.all([
      props.rpc<{ status?: AgentNetStatus }>("plugin.agent_net.status", { instanceId: instanceId.value }).catch(() => null),
      props.rpc<{ peers?: AgentNetPeer[] }>("plugin.agent_net.peers.list", { instanceId: instanceId.value, includeOffline: true }),
      props.rpc<{ invitations?: AgentNetInvitation[] }>("plugin.agent_net.invitations.list", { instanceId: instanceId.value }).catch(() => ({ invitations: [] })),
    ]);
    if (disposed || current !== epoch) return;
    status.value = nextStatus?.status ?? (nextStatus && typeof nextStatus === "object" ? (nextStatus as AgentNetStatus) : null);
    peers.value = Array.isArray(nextPeers?.peers) ? nextPeers.peers : [];
    invitations.value = Array.isArray(nextInvitations?.invitations) ? nextInvitations.invitations : [];
    unavailable.value = false;
    // A half-confirmed revoke only means something while its code is still listed.
    if (revokeConfirmId.value && !invitations.value.some((invitation) => invitation.id === revokeConfirmId.value && invitationActive(invitation))) {
      revokeConfirmId.value = "";
    }
    const drafts = { ...pathDrafts.value };
    for (const peer of peers.value) {
      // Only seed peers that have no draft yet, so an unsaved edit survives a refresh.
      if (drafts[peer.instanceId] === undefined) drafts[peer.instanceId] = peer.preferredPath ?? "auto";
    }
    pathDrafts.value = drafts;
    if (expandedPeerId.value && !peers.value.some((peer) => peer.instanceId === expandedPeerId.value)) expandedPeerId.value = "";
  } catch (cause) {
    if (disposed || current !== epoch) return;
    peers.value = [];
    invitations.value = [];
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else loadError.value = errorMessage(cause);
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

function togglePeer(peerId: string): void {
  expandedPeerId.value = expandedPeerId.value === peerId ? "" : peerId;
}

function expandPeer(peer: TopologyPeer): void {
  expandedPeerId.value = peer.instanceId;
  if (offlinePeers.value.some((entry) => entry.instanceId === peer.instanceId)) offlineOpen.value = true;
}

async function probePeer(peer: AgentNetPeer): Promise<void> {
  if (probingId.value) return;
  const current = epoch;
  const session = sessionEpoch;
  const id = peer.instanceId;
  // The result renders inside the row panel, so a folded row opens before probing.
  expandPeer(peer);
  probingId.value = id;
  const pending = { ...probeResults.value };
  delete pending[id];
  probeResults.value = pending;
  try {
    const result = await props.rpc<{ probe?: { ok?: boolean; detail?: string } }>(
      "plugin.agent_net.peers.probe",
      { instanceId: instanceId.value, peerInstanceId: id },
    );
    if (disposed || current !== epoch) return;
    probeResults.value = { ...probeResults.value, [id]: probeResultFor(peer, result?.probe) };
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else probeResults.value = { ...probeResults.value, [id]: { ok: false, text: probeFailure(errorMessage(cause)) } };
  } finally {
    if (!disposed && session === sessionEpoch) probingId.value = "";
  }
}

function probeResultFor(peer: AgentNetPeer, probe?: { ok?: boolean; detail?: string }): InlineResult {
  if (probe && probe.ok === false) return { ok: false, text: probeFailure(probe.detail) };
  return { ok: true, text: t("agentNet.probed", { name: peerLabel(peer) }) };
}

function probeFailure(detail?: string): string {
  if (!detail) return t("agentNet.probeFailedShort");
  const text = detail === "no-endpoint" ? t("agentNet.probeNoEndpoint") : detail;
  return t("agentNet.probeFailed", { detail: text });
}

function onPathChange(peerId: string, event: Event): void {
  const value = (event.target as HTMLSelectElement).value as PathPreference;
  pathDrafts.value = { ...pathDrafts.value, [peerId]: value };
  const results = { ...pathResults.value };
  delete results[peerId];
  pathResults.value = results;
}

async function savePeerPath(peer: AgentNetPeer): Promise<void> {
  const id = peer.instanceId;
  if (savingPathId.value || pathValue(peer) === (peer.preferredPath ?? "auto")) return;
  const current = epoch;
  const session = sessionEpoch;
  savingPathId.value = id;
  const pending = { ...pathResults.value };
  delete pending[id];
  pathResults.value = pending;
  try {
    await props.rpc("plugin.agent_net.peers.upsert", {
      instanceId: instanceId.value,
      peerInstanceId: id,
      preferredPath: pathValue(peer),
    });
    if (disposed || current !== epoch) return;
    const drafts = { ...pathDrafts.value };
    delete drafts[id];
    pathDrafts.value = drafts;
    pathResults.value = { ...pathResults.value, [id]: { ok: true, text: t("agentNet.pathSaved") } };
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else pathResults.value = { ...pathResults.value, [id]: { ok: false, text: errorMessage(cause) } };
  } finally {
    if (!disposed && session === sessionEpoch) savingPathId.value = "";
  }
}

function onMessageInput(peerId: string, event: Event): void {
  messageDrafts.value = { ...messageDrafts.value, [peerId]: (event.target as HTMLInputElement).value };
}

async function sendPeerMessage(peer: AgentNetPeer): Promise<void> {
  const id = peer.instanceId;
  const text = (messageDrafts.value[id] ?? "").trim();
  if (!text || messageSendingId.value) return;
  const current = epoch;
  const session = sessionEpoch;
  messageSendingId.value = id;
  const pending = { ...messageResults.value };
  delete pending[id];
  messageResults.value = pending;
  try {
    await props.rpc("plugin.agent_net.messages.send", {
      instanceId: instanceId.value,
      toInstanceId: id,
      payload: { text },
    });
    if (disposed || current !== epoch) return;
    messageDrafts.value = { ...messageDrafts.value, [id]: "" };
    messageResults.value = { ...messageResults.value, [id]: { ok: true, text: t("agentNet.messageSent") } };
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else messageResults.value = { ...messageResults.value, [id]: { ok: false, text: errorMessage(cause) } };
  } finally {
    if (!disposed && session === sessionEpoch) messageSendingId.value = "";
  }
}

function markCopied(key: string): void {
  copiedKey.value = key;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copiedKey.value = ""; }, 1600);
}

async function copyText(value: string, key: string): Promise<void> {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    try {
      document.body.append(area);
      area.select();
      document.execCommand("copy");
    } catch {
      area.remove();
      invitationError.value = t("agentNet.copyFailed");
      return;
    }
    area.remove();
  }
  markCopied(key);
}

async function createInvitation(): Promise<void> {
  if (creatingInvitation.value) return;
  const current = epoch;
  const session = sessionEpoch;
  creatingInvitation.value = true;
  invitationError.value = "";
  invitationNotice.value = "";
  try {
    const result = await props.rpc<{ invitation?: AgentNetInvitation; code?: string; token?: string }>(
      "plugin.agent_net.invitations.create",
      { instanceId: instanceId.value, scope: "message" },
    );
    if (disposed || current !== epoch) return;
    if (result?.invitation) {
      latestInvitation.value = result.invitation;
    } else {
      const code = result?.code || result?.token || "";
      if (code) latestInvitation.value = { id: code, code };
    }
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else invitationError.value = errorMessage(cause);
  } finally {
    if (!disposed && session === sessionEpoch) creatingInvitation.value = false;
  }
}

async function revokeInvitation(invitation: AgentNetInvitation): Promise<void> {
  if (revokingId.value) return;
  const current = epoch;
  const session = sessionEpoch;
  const id = invitation.id;
  revokingId.value = id;
  invitationError.value = "";
  invitationNotice.value = "";
  try {
    await props.rpc("plugin.agent_net.invitations.revoke", { instanceId: instanceId.value, invitationId: id });
    if (disposed || current !== epoch) return;
    revokeConfirmId.value = "";
    if (latestInvitation.value?.id === id) latestInvitation.value = null;
    invitationNotice.value = t("agentNet.invitationRevoked");
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else invitationError.value = errorMessage(cause);
  } finally {
    if (!disposed && session === sessionEpoch) revokingId.value = "";
  }
}

function toggleInvites(): void {
  invitesOpen.value = !invitesOpen.value;
  if (!invitesOpen.value) invitationNotice.value = "";
}

function refresh(): void {
  invitationNotice.value = "";
  void load();
}

/**
 * Everything below the device list belongs to one machine: busy flags, inline
 * results, drafts, folds and a half-confirmed revoke all reset on a switch so
 * nothing stays pinned to the machine the operator just left.
 */
function resetTransient(): void {
  expandedPeerId.value = "";
  offlineOpen.value = null;
  invitesOpen.value = false;
  topologyOpen.value = false;
  defaultPathOpen.value = false;
  invitationError.value = "";
  invitationNotice.value = "";
  latestInvitation.value = null;
  copiedKey.value = "";
  revokeConfirmId.value = "";
  creatingInvitation.value = false;
  revokingId.value = "";
  probingId.value = "";
  probeResults.value = {};
  savingPathId.value = "";
  pathDrafts.value = {};
  pathResults.value = {};
  messageDrafts.value = {};
  messageSendingId.value = "";
  messageResults.value = {};
}

watch(topologyPeers, (remote) => {
  // UI-066: with no remote peer the toggle disappears (its body is gated on
  // the same list), so a stale open flag must not survive list shrinkage.
  if (remote.length === 0) topologyOpen.value = false;
});

watch(instanceId, () => {
  sessionEpoch += 1;
  resetTransient();
  void load();
}, { immediate: true });
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
  if (copyTimer) clearTimeout(copyTimer);
  resetTransient();
});
</script>

<template>
  <section class="agent-net-card" data-test="agent-net-section" aria-labelledby="agent-net-title">
    <div class="agent-net-head">
      <span class="agent-net-icon" aria-hidden="true"><RadioTower :size="16" /></span>
      <h3 id="agent-net-title">{{ t("agentNet.title") }}</h3>
      <div v-if="!unavailable" class="agent-net-head-actions">
        <button
          type="button"
          class="agent-net-icon-button"
          data-test="agent-net-refresh"
          :disabled="loading"
          :aria-busy="loading ? 'true' : 'false'"
          :aria-label="t('agentNet.refresh')"
          :title="t('agentNet.refresh')"
          @click="refresh"
        >
          <RefreshCw :size="15" :class="{ spinning: loading }" aria-hidden="true" />
        </button>
        <button
          v-if="rows.length"
          type="button"
          class="agent-net-primary"
          data-test="agent-net-create-invite"
          :disabled="creatingInvitation"
          :aria-label="t('agentNet.createInvite')"
          :title="t('agentNet.createInvite')"
          @click="createInvitation"
        >
          <LoaderCircle v-if="creatingInvitation" :size="14" class="spinning" aria-hidden="true" />
          <Plus v-else :size="14" aria-hidden="true" />
          <span>{{ t("agentNet.createInvite") }}</span>
        </button>
      </div>
    </div>

    <p v-if="unavailable" class="agent-net-unavailable" data-test="agent-net-unavailable" role="status">{{ t("agentNet.unavailable") }}</p>

    <template v-else>
      <p class="agent-net-status" data-test="agent-net-status" aria-live="polite">
        <template v-if="loading && !rows.length">{{ t("agentNet.summaryLoading") }}</template>
        <template v-else>
          <span class="agent-net-status-dot" :class="{ on: localPeer?.online === true }" aria-hidden="true" />
          <strong class="agent-net-status-name">{{ localName }}</strong>
          <span class="agent-net-sep" aria-hidden="true">·</span>
          <span>{{ onlinePeers.length }} {{ t("agentNet.online") }} / {{ peers.length }} {{ t("agentNet.total") }}</span>
          <span class="agent-net-sep" aria-hidden="true">·</span>
          <span>{{ t("agentNet.globalDefaultPath") }} {{ pathLabel(defaultPath) }}</span>
        </template>
      </p>

      <div v-if="latest" class="agent-net-latest" data-test="agent-net-latest-code">
        <code class="agent-net-code">{{ latest.code }}</code>
        <span v-if="latest.expiry" class="agent-net-expiry">{{ latest.expiry }}</span>
        <button
          type="button"
          class="agent-net-icon-button"
          data-test="agent-net-copy-latest"
          :aria-label="t('agentNet.copyCode')"
          :title="latest.copied ? t('agentNet.copied') : t('agentNet.copyCode')"
          @click="copyText(latest.code, 'latest')"
        >
          <Check v-if="latest.copied" :size="15" aria-hidden="true" />
          <Copy v-else :size="15" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="agent-net-icon-button"
          data-test="agent-net-close-latest"
          :aria-label="t('agentNet.close')"
          :title="t('agentNet.close')"
          @click="latestInvitation = null"
        >
          <X :size="15" aria-hidden="true" />
        </button>
      </div>

      <div v-if="rows.length" class="agent-net-peer-list" data-test="agent-net-peers">
        <template v-for="(row, index) in rows" :key="row.id">
          <button
            v-if="offlinePeers.length && index === firstOfflineIndex"
            type="button"
            class="agent-net-fold agent-net-offline-toggle"
            data-test="agent-net-offline-toggle"
            :aria-expanded="offlineExpanded"
            @click="offlineOpen = !offlineExpanded"
          >
            <ChevronDown :size="14" class="agent-net-chevron" :class="{ open: offlineExpanded }" aria-hidden="true" />
            <span>{{ t("agentNet.offlineGroup") }} ({{ offlinePeers.length }})</span>
          </button>

          <div v-if="row.online || offlineExpanded" class="agent-net-peer-item" :class="{ 'is-offline': !row.online }">
            <div class="agent-net-peer-row" :class="{ selected: row.expanded }">
              <button
                type="button"
                class="agent-net-peer-main"
                :data-test="`agent-net-peer-${row.id}`"
                :aria-expanded="row.expanded"
                :aria-controls="`agent-net-peer-panel-${row.id}`"
                @click="togglePeer(row.id)"
              >
                <span class="agent-net-peer-dot" :class="{ on: row.online }" aria-hidden="true" />
                <span class="agent-net-peer-id">
                  <span class="agent-net-peer-name-line">
                    <strong :title="row.label">{{ row.label }}</strong>
                    <span v-if="row.local" class="agent-net-tag">{{ t("agentNet.topologyHub") }}</span>
                  </span>
                  <span class="agent-net-peer-meta">
                    <span v-if="row.peer.platform" class="agent-net-platform">{{ row.peer.platform }}</span>
                    <span v-if="row.latencyKnown" class="agent-net-signal" :data-test="`agent-net-signal-${row.id}`" :title="row.latency" aria-hidden="true">
                      <i v-for="bar in 4" :key="bar" :class="{ on: row.signal >= bar }" :style="{ height: `${3 + bar * 2}px` }" />
                    </span>
                    <span class="agent-net-latency" :title="row.latencyKnown ? row.latency : t('agentNet.noLatency')">{{ row.latency }}</span>
                    <span class="agent-net-path">{{ row.pathText }}</span>
                  </span>
                </span>
              </button>
              <button
                v-if="!row.local"
                type="button"
                class="agent-net-icon-button agent-net-probe"
                :data-test="`agent-net-probe-${row.id}`"
                :disabled="row.probing"
                :aria-label="`${t('agentNet.probe')} ${row.label}`"
                :title="`${t('agentNet.probe')} ${row.label}`"
                @click="probePeer(row.peer)"
              >
                <LoaderCircle v-if="row.probing" :size="15" class="spinning" aria-hidden="true" />
                <Radar v-else :size="15" aria-hidden="true" />
              </button>
            </div>

            <div
              v-if="row.expanded"
              :id="`agent-net-peer-panel-${row.id}`"
              class="agent-net-peer-panel"
              :data-test="`agent-net-peer-panel-${row.id}`"
            >
              <p
                v-if="row.probe"
                class="agent-net-inline"
                :class="{ error: !row.probe.ok }"
                :data-test="`agent-net-probe-result-${row.id}`"
                role="status"
              >{{ row.probe.text }}</p>

              <p v-if="row.local" class="agent-net-inline muted" data-test="agent-net-instance-id">
                {{ t("agentNet.instanceId") }} <code>{{ shortId(row.id) }}</code>
              </p>

              <div v-if="!row.local" class="agent-net-panel-row">
                <label class="agent-net-field">
                  <span>{{ t("agentNet.peerPath") }}</span>
                  <select
                    :value="row.draft"
                    :data-test="`agent-net-path-${row.id}`"
                    :disabled="row.saving"
                    :aria-busy="row.saving"
                    @change="onPathChange(row.id, $event)"
                  >
                    <option value="auto">{{ t("agentNet.pathAuto") }}</option>
                    <option value="direct-lan">{{ t("agentNet.pathLan") }}</option>
                    <option value="webrtc-p2p">{{ t("agentNet.pathP2p") }}</option>
                    <option value="relay">{{ t("agentNet.pathRelay") }}</option>
                  </select>
                </label>
                <button
                  v-if="row.pathDirty"
                  type="button"
                  class="agent-net-outline"
                  :data-test="`agent-net-save-path-${row.id}`"
                  :disabled="row.saving"
                  @click="savePeerPath(row.peer)"
                >
                  <LoaderCircle v-if="row.saving" :size="14" class="spinning" aria-hidden="true" />
                  {{ t("agentNet.savePath") }}
                </button>
              </div>
              <p
                v-if="row.pathResult"
                class="agent-net-inline"
                :class="{ error: !row.pathResult.ok }"
                :data-test="`agent-net-path-result-${row.id}`"
                role="status"
              >{{ row.pathResult.text }}</p>

              <p v-if="row.peer.capabilities?.length" class="agent-net-caps" :data-test="`agent-net-caps-${row.id}`">
                <span class="agent-net-caps-label">{{ t("agentNet.capabilities") }}</span>
                <span v-for="cap in row.peer.capabilities" :key="cap" class="agent-net-cap">{{ cap }}</span>
              </p>

              <form
                v-if="!row.local && row.online"
                class="agent-net-panel-row agent-net-message-row"
                :data-test="`agent-net-message-${row.id}`"
                @submit.prevent="sendPeerMessage(row.peer)"
              >
                <label class="agent-net-field agent-net-grow">
                  <span>{{ t("agentNet.message") }}</span>
                  <input
                    :value="row.message"
                    :data-test="`agent-net-message-text-${row.id}`"
                    type="text"
                    :placeholder="t('agentNet.messagePlaceholder')"
                    @input="onMessageInput(row.id, $event)"
                  >
                </label>
                <button
                  type="submit"
                  class="agent-net-outline agent-net-send"
                  :data-test="`agent-net-message-send-${row.id}`"
                  :disabled="row.sending || !row.message.trim()"
                  :aria-label="t('agentNet.sendMessage')"
                  :title="t('agentNet.sendMessage')"
                >
                  <LoaderCircle v-if="row.sending" :size="15" class="spinning" aria-hidden="true" />
                  <SendHorizontal v-else :size="15" aria-hidden="true" />
                </button>
              </form>
              <p v-else-if="!row.local" class="agent-net-inline muted" data-test="agent-net-offline-notice">
                {{ t("agentNet.offlineNotice") }}
              </p>
              <p
                v-if="row.messageResult"
                class="agent-net-inline"
                :class="{ error: !row.messageResult.ok }"
                :data-test="`agent-net-message-result-${row.id}`"
                role="status"
              >{{ row.messageResult.text }}</p>
            </div>
          </div>
        </template>
      </div>

      <div v-else-if="!loading && !loadError" class="agent-net-empty" data-test="agent-net-empty">
        <p>{{ t("agentNet.noPeers") }}</p>
        <button
          type="button"
          class="agent-net-primary"
          data-test="agent-net-empty-create"
          :disabled="creatingInvitation"
          @click="createInvitation"
        >
          <LoaderCircle v-if="creatingInvitation" :size="14" class="spinning" aria-hidden="true" />
          <Plus v-else :size="14" aria-hidden="true" />
          <span>{{ t("agentNet.createInvite") }}</span>
        </button>
      </div>

      <div class="agent-net-folds">
        <button
          v-if="inviteFoldCount || invitationNotice"
          type="button"
          class="agent-net-fold"
          data-test="agent-net-invites-toggle"
          :aria-expanded="invitesOpen"
          aria-controls="agent-net-invites"
          @click="toggleInvites"
        >
          <ChevronDown :size="14" class="agent-net-chevron" :class="{ open: invitesOpen }" aria-hidden="true" />
          <span>{{ t("agentNet.inviteHistory") }}<template v-if="inviteFoldCount"> ({{ inviteFoldCount }})</template></span>
        </button>
        <button
          v-if="topologyPeers.length"
          type="button"
          class="agent-net-fold"
          data-test="agent-net-topology-toggle"
          :aria-expanded="topologyOpen"
          aria-controls="agent-net-topology-body"
          @click="topologyOpen = !topologyOpen"
        >
          <ChevronDown :size="14" class="agent-net-chevron" :class="{ open: topologyOpen }" aria-hidden="true" />
          <span>{{ t("agentNet.topologyTitle") }}</span>
        </button>
        <button
          type="button"
          class="agent-net-fold"
          data-test="agent-net-default-path-toggle"
          :aria-expanded="defaultPathOpen"
          aria-controls="agent-net-default-path"
          @click="defaultPathOpen = !defaultPathOpen"
        >
          <ChevronDown :size="14" class="agent-net-chevron" :class="{ open: defaultPathOpen }" aria-hidden="true" />
          <span>{{ t("agentNet.globalDefaultPath") }}: {{ pathLabel(defaultPath) }}</span>
        </button>
      </div>

      <div v-if="invitesOpen && (inviteFoldCount || invitationNotice)" id="agent-net-invites" class="agent-net-invites" data-test="agent-net-invitations">
        <p v-if="invitationError" class="agent-net-inline error" role="alert" data-test="agent-net-invitation-error">{{ invitationError }}</p>
        <p v-if="invitationNotice" class="agent-net-inline" role="status" data-test="agent-net-invitation-notice">{{ invitationNotice }}</p>
        <div v-for="invite in invites" :key="invite.id" class="agent-net-invite-row" :data-test="`agent-net-invite-${invite.id}`">
          <code class="agent-net-code">{{ invite.code }}</code>
          <span v-if="invite.expiry" class="agent-net-expiry">{{ invite.expiry }}</span>
          <button
            type="button"
            class="agent-net-icon-button"
            :data-test="`agent-net-copy-${invite.id}`"
            :aria-label="t('agentNet.copyCode')"
            :title="invite.copied ? t('agentNet.copied') : t('agentNet.copyCode')"
            @click="copyText(invite.code, `inv:${invite.id}`)"
          >
            <Check v-if="invite.copied" :size="14" aria-hidden="true" />
            <Copy v-else :size="14" aria-hidden="true" />
          </button>
          <template v-if="invite.confirming">
            <span class="agent-net-confirm-text">{{ t("agentNet.revokeConfirm") }}</span>
            <button
              type="button"
              class="agent-net-danger"
              :data-test="`agent-net-revoke-confirm-${invite.id}`"
              :disabled="invite.revoking"
              @click="revokeInvitation(invite.invitation)"
            >{{ t("agentNet.revoke") }}</button>
            <button
              type="button"
              class="agent-net-outline"
              :data-test="`agent-net-revoke-cancel-${invite.id}`"
              @click="revokeConfirmId = ''"
            >{{ t("common.cancel") }}</button>
          </template>
          <button
            v-else
            type="button"
            class="agent-net-icon-button"
            :data-test="`agent-net-revoke-${invite.id}`"
            :aria-label="t('agentNet.revoke')"
            :title="t('agentNet.revoke')"
            @click="revokeConfirmId = invite.id"
          >
            <X :size="14" aria-hidden="true" />
          </button>
        </div>
        <p v-if="inactiveCount" class="agent-net-inline muted">{{ t("agentNet.invitationsInactive", { count: inactiveCount }) }}</p>
      </div>

      <div v-if="topologyOpen && topologyPeers.length" id="agent-net-topology-body" class="agent-net-topology-body" data-test="agent-net-topology-body">
        <AgentNetTopology
          :peers="topologyPeers"
          :selected-id="expandedPeerId"
          :local-id="selfId"
          :local-name="localName"
          @select="expandPeer"
        />
      </div>

      <div v-if="defaultPathOpen" id="agent-net-default-path" class="agent-net-default-path" data-test="agent-net-default-path">
        <p class="agent-net-inline muted">{{ t("agentNet.defaultPathHint") }}</p>
      </div>
    </template>

    <p v-if="loadError" class="agent-net-inline error" role="alert" data-test="agent-net-error">{{ loadError }}</p>
  </section>
</template>

<style scoped>
.agent-net-card { display: grid; min-width: 0; gap: 0.5rem; padding: 1rem; }
.agent-net-head { display: flex; min-width: 0; align-items: center; gap: 0.5rem; }
.agent-net-icon { display: grid; flex: none; place-items: center; width: 2rem; height: 2rem; border-radius: 0.625rem; background: var(--fill-track); color: var(--fg-muted); }
.agent-net-head h3 { margin: 0; font-size: 0.9375rem; font-weight: 650; color: var(--fg); }
.agent-net-head-actions { display: flex; align-items: center; gap: 0.25rem; margin-left: auto; }
.agent-net-icon-button { display: grid; flex: none; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear; }
.agent-net-icon-button:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.agent-net-icon-button:disabled { color: var(--fg-muted); cursor: default; }
.agent-net-primary { display: inline-flex; flex: none; align-items: center; gap: 0.375rem; min-height: 2rem; border: 0; border-radius: 999px; background: var(--accent); padding: 0 0.75rem; color: var(--on-accent); font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear; }
.agent-net-primary:hover:not(:disabled) { background: rgb(var(--c-accent-hover)); }
.agent-net-primary:disabled { background: var(--fill-track); color: var(--fg-muted); cursor: default; }
.agent-net-status { display: flex; margin: 0; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.125rem 0.375rem; color: var(--fg-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.agent-net-status-name { overflow: hidden; max-width: 12rem; color: var(--fg); font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.agent-net-status-dot { flex: none; width: 0.375rem; height: 0.375rem; border: 1.5px solid var(--fg-muted); border-radius: 999px; }
.agent-net-status-dot.on { border: 0; background: rgb(var(--c-run)); }
.agent-net-sep { color: var(--fg-muted); }
.agent-net-latest, .agent-net-invite-row { display: flex; align-items: center; gap: 0.375rem; min-width: 0; }
.agent-net-invite-row { flex-wrap: wrap; }
.agent-net-code { overflow: hidden; border-radius: 0.5rem; background: var(--fill-track); padding: 0.125rem 0.4375rem; color: var(--fg); font-family: var(--font-mono); font-size: 0.75rem; text-overflow: ellipsis; white-space: nowrap; }
.agent-net-expiry { flex: none; color: var(--fg-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.agent-net-peer-list { display: grid; min-width: 0; }
.agent-net-peer-item { min-width: 0; border-top: 1px solid var(--hairline); }
.agent-net-peer-row { display: flex; min-width: 0; align-items: center; gap: 0.25rem; border-radius: 0.75rem; }
.agent-net-peer-row.selected { background: var(--fill-strong); outline: 1px solid var(--hairline-strong); outline-offset: -1px; }
.agent-net-peer-main { display: flex; flex: 1; min-width: 0; min-height: 3rem; align-items: center; gap: 0.625rem; border: 0; border-radius: 0.75rem; background: transparent; padding: 0.375rem 0.25rem; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.agent-net-peer-dot { flex: none; width: 0.5rem; height: 0.5rem; border: 1.5px solid var(--fg-muted); border-radius: 999px; background: transparent; }
.agent-net-peer-dot.on { border: 0; background: rgb(var(--c-run)); }
.agent-net-peer-id { display: grid; flex: 1; min-width: 0; gap: 0.125rem; }
.agent-net-peer-name-line { display: flex; min-width: 0; align-items: center; gap: 0.375rem; }
.agent-net-peer-name-line strong { overflow: hidden; color: var(--fg); font-size: 0.8125rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.agent-net-tag { flex: none; border: 1px solid var(--hairline-strong); border-radius: 999px; padding: 0 0.3125rem; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.25rem; }
.agent-net-peer-meta { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.125rem 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.agent-net-platform { overflow: hidden; max-width: 10rem; text-overflow: ellipsis; white-space: nowrap; }
.agent-net-signal { display: inline-flex; flex: none; align-items: flex-end; gap: 2px; }
.agent-net-signal i { display: block; width: 3px; border-radius: 1px; background: var(--fill-track); }
.agent-net-signal i.on { background: var(--fg-muted); }
.agent-net-latency { font-variant-numeric: tabular-nums; }
.agent-net-path { color: var(--fg-muted); }
.agent-net-peer-panel { display: grid; min-width: 0; gap: 0.5rem; padding: 0.25rem 0.25rem 0.75rem 1.375rem; animation: agent-net-panel-in var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.agent-net-panel-row { display: flex; min-width: 0; flex-wrap: wrap; align-items: end; gap: 0.5rem; }
.agent-net-field { display: grid; min-width: 0; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.agent-net-field select, .agent-net-field input { min-width: 0; min-height: 2rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.25rem 0.5rem; color: var(--fg); font: inherit; font-size: 0.8125rem; }
.agent-net-field input::placeholder { color: var(--fg-muted); opacity: 1; }
.agent-net-grow { flex: 1 1 10rem; }
.agent-net-outline, .agent-net-danger { display: inline-flex; flex: none; min-height: 2rem; align-items: center; justify-content: center; gap: 0.375rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear; }
.agent-net-outline { color: var(--fg); }
.agent-net-danger { color: var(--danger); }
.agent-net-outline:hover:not(:disabled), .agent-net-danger:hover:not(:disabled) { background: var(--fill-hover); }
.agent-net-outline:disabled { border-color: var(--hairline); color: var(--fg-muted); cursor: default; }
.agent-net-danger:disabled { border-color: var(--hairline); color: var(--fg-muted); cursor: default; }
.agent-net-send { width: 2rem; min-width: 2rem; padding: 0; }
.agent-net-inline { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.agent-net-inline.error { color: var(--danger); }
.agent-net-inline.muted { color: var(--fg-muted); }
.agent-net-inline code { font-family: var(--font-mono); font-size: 0.75rem; }
.agent-net-caps { display: flex; margin: 0; flex-wrap: wrap; align-items: center; gap: 0.25rem; }
.agent-net-caps-label { color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.agent-net-cap { border-radius: 999px; background: var(--fill-track); padding: 0.0625rem 0.4375rem; color: var(--fg-muted); font-size: 0.75rem; }
.agent-net-folds { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.75rem; }
.agent-net-fold { display: inline-flex; min-height: 2rem; align-items: center; gap: 0.25rem; border: 0; border-radius: 0.5rem; background: transparent; padding: 0 0.25rem; color: var(--fg-muted); font: inherit; font-size: 0.75rem; cursor: pointer; transition: color var(--dur-micro, 100ms) linear; }
.agent-net-fold:hover { color: var(--fg); }
.agent-net-offline-toggle { width: 100%; justify-content: flex-start; margin-top: 0.25rem; border-top: 1px solid var(--hairline); border-radius: 0; padding-left: 0; }
.agent-net-icon-button:focus-visible,
.agent-net-primary:focus-visible,
.agent-net-outline:focus-visible,
.agent-net-danger:focus-visible,
.agent-net-fold:focus-visible,
.agent-net-peer-main:focus-visible,
.agent-net-field select:focus-visible,
.agent-net-field input:focus-visible { border-color: var(--border-focus); outline: none; box-shadow: none; }
.agent-net-chevron { transform: rotate(-90deg); transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.agent-net-chevron.open { transform: rotate(0deg); }
.agent-net-invites, .agent-net-topology-body, .agent-net-default-path { display: grid; min-width: 0; gap: 0.25rem; }
.agent-net-confirm-text { color: var(--fg); font-size: 0.75rem; }
.agent-net-empty { display: grid; justify-items: start; gap: 0.5rem; }
.agent-net-empty p { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; }
.agent-net-unavailable { margin: 0; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--fill-track); padding: 0.5rem 0.625rem; color: var(--fg-muted); font-size: 0.8125rem; }
.spinning { animation: agent-net-spin 900ms linear infinite; }
@keyframes agent-net-spin { to { transform: rotate(360deg); } }
@keyframes agent-net-panel-in { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: translateY(0); } }
@media (max-width: 640px) {
  .agent-net-field { flex: 1 1 100%; }
}
@media (pointer: coarse) {
  .agent-net-icon-button, .agent-net-primary, .agent-net-outline, .agent-net-danger, .agent-net-fold { min-width: 44px; min-height: 44px; }
  .agent-net-peer-main { min-height: 56px; }
  .agent-net-field select, .agent-net-field input { min-height: 44px; }
  .agent-net-send { width: 44px; min-width: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .agent-net-icon-button, .agent-net-primary, .agent-net-outline, .agent-net-danger, .agent-net-fold, .agent-net-chevron { transition: none; }
  .agent-net-peer-panel { animation: none; }
}
</style>
