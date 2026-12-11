<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Copy, LoaderCircle, RadioTower, RefreshCw, SendHorizontal, TicketCheck, X } from "lucide-vue-next";
import { isPluginUnavailable } from "../lib/bot-group-api";
import AgentNetTopology, { type TopologyPeer } from "./AgentNetTopology.vue";
import { signalBars } from "./signal-meter";
import type { MachineSettingsRpc } from "./machine-settings-render";
import type { WorkbenchState } from "../thread/plugin-ui";

type PathPreference = "auto" | "direct-lan" | "webrtc-p2p" | "relay";
type ActivePath = string;

interface AgentNetPeer {
  instanceId: string;
  name?: string;
  online?: boolean;
  platform?: string;
  capabilities?: string[];
  preferredPath?: PathPreference;
  activePath?: ActivePath;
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
  revoked?: boolean;
}

const props = defineProps<{
  rpc: MachineSettingsRpc;
  store?: {
    loadRemoteInstances?: (includeOffline?: boolean) => Promise<unknown>;
    data?: { remoteInstances?: Array<{ instanceId: string; online: boolean }> };
  };
  workbenchState?: WorkbenchState;
}>();

const { t } = useI18n();
const instanceId = computed(() => props.workbenchState?.activeScope?.instanceId ?? "local");

const status = ref<AgentNetStatus | null>(null);
const peers = ref<AgentNetPeer[]>([]);
const invitations = ref<AgentNetInvitation[]>([]);
const unavailable = ref(false);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const probingId = ref("");
const pathPreference = ref<PathPreference>("auto");
const pathPeerId = ref("");
const pathSaving = ref(false);
const creatingInvitation = ref(false);
const revokingId = ref("");
const lastInvitationCode = ref("");
const messageText = ref("");
const messagePeerId = ref("");
const messageSending = ref(false);
const messageNotice = ref("");
const selectedPeerId = ref("");
const showOffline = ref(true);

let disposed = false;
let epoch = 0;

const onlinePeers = computed(() => peers.value.filter((peer) => peer.online).length);
const sortedPeers = computed(() => [...peers.value].sort((a, b) => Number(b.online === true) - Number(a.online === true) || (a.name || a.instanceId).localeCompare(b.name || b.instanceId)));
const onlinePeerList = computed(() => sortedPeers.value.filter((peer) => peer.online));
const offlinePeerList = computed(() => sortedPeers.value.filter((peer) => !peer.online));
const topologyPeers = computed<TopologyPeer[]>(() => sortedPeers.value as TopologyPeer[]);

function selectPeer(peer: TopologyPeer): void {
  selectedPeerId.value = peer.instanceId;
}

function selectPeerForMessage(peer: TopologyPeer): void {
  selectedPeerId.value = peer.instanceId;
  messagePeerId.value = peer.instanceId;
}

function probeTopologyPeer(peer: TopologyPeer): void {
  const found = peers.value.find((entry) => entry.instanceId === peer.instanceId);
  if (found) void probe(found);
}

async function savePathForPeer(peer: TopologyPeer, path: string): Promise<void> {
  if (pathSaving.value) return;
  const current = epoch;
  pathPeerId.value = peer.instanceId;
  pathPreference.value = path as PathPreference;
  pathSaving.value = true;
  error.value = "";
  notice.value = "";
  try {
    await props.rpc("plugin.agent_net.peers.upsert", {
      instanceId: instanceId.value,
      peerInstanceId: peer.instanceId,
      preferredPath: path,
    });
    if (disposed || current !== epoch) return;
    notice.value = t("agentNet.pathSaved");
    pathSaving.value = false;
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    // A mid-save refresh bumps epoch, so the request finishing must still
    // clear the busy flag — otherwise the selector stays locked forever.
    // Only the disposed guard remains (no state writes after unmount).
    if (!disposed) pathSaving.value = false;
  }
}

function pathBadge(path?: string): string {
  if (path === "direct-lan" || path === "lan") return t("agentNet.pathLan");
  if (path === "webrtc-p2p" || path === "webrtc" || path === "p2p") return t("agentNet.pathP2p");
  if (path === "relay") return t("agentNet.pathRelay");
  return t("agentNet.pathAuto");
}

function latencyText(peer: AgentNetPeer): string {
  return typeof peer.latencyMs === "number" && Number.isFinite(peer.latencyMs)
    ? `${Math.round(peer.latencyMs)} ms`
    : "—";
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function load(): Promise<void> {
  const current = ++epoch;
  loading.value = true;
  error.value = "";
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
    if (!messagePeerId.value) messagePeerId.value = peers.value.find((peer) => peer.online)?.instanceId ?? peers.value[0]?.instanceId ?? "";
    if (!selectedPeerId.value || !peers.value.some((peer) => peer.instanceId === selectedPeerId.value)) {
      selectedPeerId.value = peers.value.find((peer) => peer.online)?.instanceId ?? peers.value[0]?.instanceId ?? "";
    }
    if (!pathPeerId.value || !peers.value.some((peer) => peer.instanceId === pathPeerId.value)) {
      pathPeerId.value = peers.value.find((peer) => peer.online)?.instanceId ?? peers.value[0]?.instanceId ?? "";
    }
    const pathPeer = peers.value.find((peer) => peer.instanceId === pathPeerId.value);
    pathPreference.value = pathPeer?.preferredPath ?? "auto";
  } catch (cause) {
    if (disposed || current !== epoch) return;
    peers.value = [];
    invitations.value = [];
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

async function probe(peer: AgentNetPeer): Promise<void> {
  if (probingId.value) return;
  const current = epoch;
  probingId.value = peer.instanceId;
  error.value = "";
  notice.value = "";
  try {
    await props.rpc("plugin.agent_net.peers.probe", { instanceId: instanceId.value, peerInstanceId: peer.instanceId });
    if (disposed || current !== epoch) return;
    notice.value = t("agentNet.probed", { name: peer.name || peer.instanceId });
    // load() bumps epoch, so reset busy before it — the finally guard would
    // otherwise never match and the button stays disabled forever.
    probingId.value = "";
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    // A mid-flight refresh bumps epoch; the busy flag must still reset
    // while mounted or the probe button stays disabled forever (we already
    // released it before load() on the happy path). Only disposed guards.
    if (!disposed) probingId.value = "";
  }
}

async function savePathPreference(): Promise<void> {
  if (pathSaving.value || !pathPeerId.value) return;
  const current = epoch;
  pathSaving.value = true;
  error.value = "";
  notice.value = "";
  try {
    await props.rpc("plugin.agent_net.peers.upsert", {
      instanceId: instanceId.value,
      peerInstanceId: pathPeerId.value,
      preferredPath: pathPreference.value,
    });
    if (disposed || current !== epoch) return;
    notice.value = t("agentNet.pathSaved");
    pathSaving.value = false;
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    // See savePathForPeer: a mid-save refresh must not strand pathSaving.
    if (!disposed) pathSaving.value = false;
  }
}

function visibleInvitationCode(invitation: AgentNetInvitation): string {
  return invitation.code || invitation.token || "";
}

async function createInvitation(): Promise<void> {
  if (creatingInvitation.value) return;
  const current = epoch;
  creatingInvitation.value = true;
  error.value = "";
  notice.value = "";
  try {
    const result = await props.rpc<{ invitation?: AgentNetInvitation; code?: string; token?: string }>(
      "plugin.agent_net.invitations.create",
      { instanceId: instanceId.value, scope: "message" },
    );
    if (disposed || current !== epoch) return;
    const code = result?.invitation ? visibleInvitationCode(result.invitation) : result?.code || result?.token || "";
    if (code) lastInvitationCode.value = code;
    notice.value = t("agentNet.invitationCreated");
    creatingInvitation.value = false;
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    // Same busy-flag reset as savePathForPeer: never strand on epoch drift.
    if (!disposed) creatingInvitation.value = false;
  }
}

async function copyText(value: string): Promise<void> {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    notice.value = t("agentNet.copied");
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    try {
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      notice.value = t("agentNet.copied");
    } catch {
      error.value = t("agentNet.copyFailed");
    } finally {
      area.remove();
    }
  }
}

async function revokeInvitation(invitation: AgentNetInvitation): Promise<void> {
  if (revokingId.value) return;
  const current = epoch;
  revokingId.value = invitation.id;
  error.value = "";
  notice.value = "";
  try {
    await props.rpc("plugin.agent_net.invitations.revoke", { instanceId: instanceId.value, invitationId: invitation.id });
    if (disposed || current !== epoch) return;
    if (lastInvitationCode.value && visibleInvitationCode(invitation) === lastInvitationCode.value) lastInvitationCode.value = "";
    notice.value = t("agentNet.invitationRevoked");
    revokingId.value = "";
    await load();
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    // Same busy-flag reset as savePathForPeer: never strand on epoch drift.
    if (!disposed) revokingId.value = "";
  }
}

async function sendMessage(): Promise<void> {
  if (messageSending.value || !messagePeerId.value || !messageText.value.trim()) return;
  const current = epoch;
  messageSending.value = true;
  messageNotice.value = "";
  error.value = "";
  try {
    await props.rpc("plugin.agent_net.messages.send", {
      instanceId: instanceId.value,
      toInstanceId: messagePeerId.value,
      payload: { text: messageText.value.trim() },
    });
    if (disposed || current !== epoch) return;
    messageText.value = "";
    messageNotice.value = t("agentNet.messageSent");
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    // Same busy-flag reset as savePathForPeer: never strand on epoch drift.
    if (!disposed) messageSending.value = false;
  }
}

watch(pathPeerId, (peerId) => {
  const peer = peers.value.find((entry) => entry.instanceId === peerId);
  // A peer without its own preference falls back to auto, never to the
  // read-only global default.
  pathPreference.value = peer?.preferredPath ?? "auto";
});

watch(instanceId, () => { void load(); }, { immediate: true });
onBeforeUnmount(() => { disposed = true; epoch += 1; });
</script>

<template>
  <section class="agent-net-card" data-test="agent-net-section" aria-labelledby="agent-net-title">
    <div class="agent-net-head">
      <div class="agent-net-heading">
        <span class="agent-net-icon" aria-hidden="true"><RadioTower :size="16" /></span>
        <div class="min-w-0">
          <h3 id="agent-net-title">{{ t("agentNet.title") }}</h3>
          <p>{{ t("agentNet.subtitle") }}</p>
        </div>
      </div>
      <button type="button" class="agent-net-icon-button" data-test="agent-net-refresh" :disabled="loading" :aria-label="t('common.retry')" @click="load">
        <RefreshCw :size="15" :class="{ spinning: loading }" aria-hidden="true" />
      </button>
    </div>

    <p v-if="unavailable" class="agent-net-unavailable" data-test="agent-net-unavailable" role="status">{{ t("agentNet.unavailable") }}</p>

    <template v-else>
      <div class="agent-net-stats" data-test="agent-net-stats">
        <span><strong>{{ onlinePeers }}</strong> {{ t("agentNet.online") }}</span>
        <span><strong>{{ peers.length }}</strong> {{ t("agentNet.total") }}</span>
        <span>{{ t("agentNet.globalDefaultPath") }}: {{ pathBadge(status?.defaultPathPreference) }}</span>
      </div>

      <AgentNetTopology
        :peers="topologyPeers"
        :selected-id="selectedPeerId"
        :probing-id="probingId"
        :saving-path-id="pathSaving ? pathPeerId : ''"
        :local-name="status?.instanceId"
        @select="selectPeer"
        @probe="probeTopologyPeer"
        @save-path="savePathForPeer"
        @message="selectPeerForMessage"
      />

      <ul v-if="onlinePeerList.length" class="agent-net-peers" data-test="agent-net-peers">
        <li v-for="peer in onlinePeerList" :key="peer.instanceId" class="agent-net-peer is-device-card" :data-test="`agent-net-peer-${peer.instanceId}`">
          <span class="agent-net-dot online" aria-hidden="true" />
          <span class="agent-net-peer-main">
            <strong :title="peer.name || peer.instanceId">{{ peer.name || peer.instanceId }}</strong>
            <small>{{ peer.platform || peer.instanceId }}</small>
          </span>
          <span class="agent-net-signal" :data-test="`agent-net-card-signal-${peer.instanceId}`" title="" aria-hidden="true">
            <i v-for="bar in 4" :key="bar" :class="[`bar-${bar}`, { on: signalBars(peer) >= bar }]" />
          </span>
          <span class="agent-net-path">{{ pathBadge(peer.activePath || peer.preferredPath) }}</span>
          <span class="agent-net-latency">{{ latencyText(peer) }}</span>
          <span v-if="peer.capabilities?.length" class="agent-net-capabilities">
            <span v-for="cap in peer.capabilities.slice(0, 3)" :key="cap" class="agent-net-cap">{{ cap }}</span>
          </span>
          <button
            type="button"
            class="agent-net-probe"
            :data-test="`agent-net-probe-${peer.instanceId}`"
            :disabled="probingId === peer.instanceId"
            @click="probe(peer)"
          >
            <LoaderCircle v-if="probingId === peer.instanceId" :size="13" class="spinning" aria-hidden="true" />
            {{ t("agentNet.probe") }}
          </button>
        </li>
      </ul>
      <div v-if="offlinePeerList.length" class="agent-net-offline">
        <button type="button" class="agent-net-offline-toggle" data-test="agent-net-offline-toggle" :aria-expanded="showOffline" @click="showOffline = !showOffline">
          {{ t("agentNet.offlineGroup") }} ({{ offlinePeerList.length }}) · {{ showOffline ? t("agentNet.hideOffline") : t("agentNet.showOffline") }}
        </button>
        <ul v-if="showOffline" class="agent-net-peers" data-test="agent-net-offline-peers">
          <li v-for="peer in offlinePeerList" :key="peer.instanceId" class="agent-net-peer" :data-test="`agent-net-peer-${peer.instanceId}`">
            <span class="agent-net-dot" aria-hidden="true" />
            <span class="agent-net-peer-main">
              <strong :title="peer.name || peer.instanceId">{{ peer.name || peer.instanceId }}</strong>
              <small>{{ peer.platform || peer.instanceId }}</small>
            </span>
            <span class="agent-net-path">{{ pathBadge(peer.activePath || peer.preferredPath) }}</span>
            <span class="agent-net-latency">{{ latencyText(peer) }}</span>
            <button
              type="button"
              class="agent-net-probe"
              :data-test="`agent-net-probe-${peer.instanceId}`"
              :disabled="probingId === peer.instanceId"
              @click="probe(peer)"
            >
              {{ t("agentNet.probe") }}
            </button>
          </li>
        </ul>
      </div>
      <p v-else-if="!sortedPeers.length" class="agent-net-empty">{{ t("agentNet.noPeers") }}</p>

      <div class="agent-net-row">
        <label class="agent-net-field">
          <span>{{ t("agentNet.pathPeer") }}</span>
          <select v-model="pathPeerId" data-test="agent-net-path-peer" :disabled="pathSaving || !sortedPeers.length">
            <option v-for="peer in sortedPeers" :key="peer.instanceId" :value="peer.instanceId">{{ peer.name || peer.instanceId }}</option>
          </select>
        </label>
        <label class="agent-net-field">
          <span>{{ t("agentNet.peerPath") }}</span>
          <select v-model="pathPreference" data-test="agent-net-path-preference" :disabled="pathSaving || !pathPeerId">
            <option value="auto">{{ t("agentNet.pathAuto") }}</option>
            <option value="direct-lan">{{ t("agentNet.pathLan") }}</option>
            <option value="webrtc-p2p">{{ t("agentNet.pathP2p") }}</option>
            <option value="relay">{{ t("agentNet.pathRelay") }}</option>
          </select>
        </label>
        <button type="button" class="agent-net-action" data-test="agent-net-save-path" :disabled="pathSaving || !pathPeerId" @click="savePathPreference">
          <LoaderCircle v-if="pathSaving" :size="13" class="spinning" aria-hidden="true" />
          {{ t("agentNet.savePath") }}
        </button>
      </div>

      <div class="agent-net-invite">
        <button type="button" class="agent-net-action" data-test="agent-net-create-invite" :disabled="creatingInvitation" @click="createInvitation">
          <TicketCheck :size="14" aria-hidden="true" />
          {{ creatingInvitation ? t("common.saving") : t("agentNet.createInvite") }}
        </button>
        <div v-if="lastInvitationCode" class="agent-net-code" data-test="agent-net-latest-code">
          <code>{{ lastInvitationCode }}</code>
          <button type="button" class="agent-net-copy" data-test="agent-net-copy-latest" :aria-label="t('agentNet.copyCode')" @click="copyText(lastInvitationCode)">
            <Copy :size="14" aria-hidden="true" />
          </button>
        </div>
        <ul v-if="invitations.length" class="agent-net-invitations" data-test="agent-net-invitations">
          <li v-for="invitation in invitations" :key="invitation.id" class="agent-net-invitation">
            <code v-if="visibleInvitationCode(invitation)">{{ visibleInvitationCode(invitation) }}</code>
            <span v-else>{{ invitation.id }}</span>
            <button type="button" class="agent-net-copy" :data-test="`agent-net-copy-${invitation.id}`" :disabled="!visibleInvitationCode(invitation)" :aria-label="t('agentNet.copyCode')" @click="copyText(visibleInvitationCode(invitation))">
              <Copy :size="14" aria-hidden="true" />
            </button>
            <button type="button" class="agent-net-revoke" :data-test="`agent-net-revoke-${invitation.id}`" :disabled="revokingId === invitation.id || invitation.revoked" @click="revokeInvitation(invitation)">
              <X :size="14" aria-hidden="true" />{{ t("agentNet.revoke") }}
            </button>
          </li>
        </ul>
      </div>

      <form class="agent-net-message" data-test="agent-net-message-form" @submit.prevent="sendMessage">
        <label>
          <span>{{ t("agentNet.messageTo") }}</span>
          <select v-model="messagePeerId" data-test="agent-net-message-peer" :disabled="!sortedPeers.length">
            <option v-for="peer in sortedPeers" :key="peer.instanceId" :value="peer.instanceId">{{ peer.name || peer.instanceId }}</option>
          </select>
        </label>
        <label>
          <span>{{ t("agentNet.message") }}</span>
          <input v-model="messageText" data-test="agent-net-message-text" type="text" :placeholder="t('agentNet.messagePlaceholder')">
        </label>
        <button type="submit" class="agent-net-action" data-test="agent-net-message-send" :disabled="messageSending || !messagePeerId || !messageText.trim()">
          <SendHorizontal :size="14" aria-hidden="true" />{{ t("agentNet.sendMessage") }}
        </button>
      </form>
      <p v-if="messageNotice" class="agent-net-notice" role="status">{{ messageNotice }}</p>
    </template>

    <p v-if="error" class="agent-net-error" role="alert" data-test="agent-net-error">{{ error }}</p>
    <p v-if="notice" class="agent-net-notice" role="status" data-test="agent-net-notice">{{ notice }}</p>
  </section>
</template>

<style scoped>
.agent-net-card { display: grid; min-width: 0; gap: 0.875rem; padding: 1rem; }
.agent-net-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; min-width: 0; }
.agent-net-heading { display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
.agent-net-heading h3 { margin: 0; font-size: 0.9375rem; font-weight: 650; }
.agent-net-heading p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.agent-net-icon { display: grid; flex: none; place-items: center; width: 2rem; height: 2rem; border-radius: 0.625rem; background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.agent-net-icon-button { display: grid; flex: none; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.agent-net-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.agent-net-icon-button:active:not(:disabled) { transform: scale(0.94); }
.agent-net-icon-button:disabled { opacity: 0.45; cursor: default; }
.agent-net-stats { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; color: var(--fg-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.agent-net-stats strong { color: var(--fg); }
.agent-net-peers, .agent-net-invitations { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
.agent-net-peer { display: flex; align-items: center; gap: 0.625rem; min-width: 0; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--surface); padding: 0.5rem 0.625rem; }
.agent-net-dot { flex: none; width: 0.5rem; height: 0.5rem; border-radius: 999px; background: var(--fg-muted); }
.agent-net-dot.online { background: var(--success, #2f855a); }
.agent-net-peer-main { display: grid; min-width: 0; flex: 1; }
.agent-net-peer-main strong, .agent-net-peer-main small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-net-peer-main strong { font-size: 0.8125rem; }
.agent-net-peer-main small { color: var(--fg-muted); font-size: 0.6875rem; }
.agent-net-path { flex: none; border-radius: 999px; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); padding: 0.125rem 0.4375rem; font-size: 0.6875rem; font-weight: 650; }
.agent-net-latency { flex: none; color: var(--fg-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.agent-net-probe, .agent-net-action { display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 0.375rem; min-height: 2rem; border-radius: 999px; padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.agent-net-probe { border: 1px solid var(--hairline-strong); background: transparent; color: var(--fg); }
.agent-net-action { border: 0; background: var(--accent); color: var(--on-accent); }
.agent-net-action:hover:not(:disabled), .agent-net-probe:hover:not(:disabled) { background: var(--fill-hover); }
.agent-net-action:hover:not(:disabled) { background: var(--c-accent-hover); }
.agent-net-probe:active:not(:disabled), .agent-net-action:active:not(:disabled) { transform: scale(0.97); }
.agent-net-probe:disabled, .agent-net-action:disabled { opacity: 0.5; cursor: default; }
.agent-net-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: end; gap: 0.625rem; min-width: 0; }
.agent-net-message { display: grid; grid-template-columns: minmax(0, 11rem) minmax(0, 1fr) auto; align-items: end; gap: 0.625rem; min-width: 0; }
.agent-net-field, .agent-net-message label { display: grid; min-width: 0; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.agent-net-field select, .agent-net-message select, .agent-net-message input { min-width: 0; min-height: 2rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.375rem 0.5rem; color: var(--fg); font: inherit; font-size: 0.8125rem; }
.agent-net-invite { display: grid; min-width: 0; gap: 0.625rem; justify-items: start; }
.agent-net-code, .agent-net-invitation { display: flex; align-items: center; gap: 0.375rem; min-width: 0; max-width: 100%; }
.agent-net-code code, .agent-net-invitation code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border-radius: 0.5rem; background: var(--fill-track); padding: 0.25rem 0.5rem; color: var(--fg); font-size: 0.75rem; }
.agent-net-copy, .agent-net-revoke { display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 0.25rem; min-width: 2rem; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg); font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; }
.agent-net-revoke { color: var(--danger); }
.agent-net-copy:disabled, .agent-net-revoke:disabled { opacity: 0.5; cursor: default; }
.agent-net-empty { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; }
.agent-net-unavailable, .agent-net-notice { margin: 0; border-radius: 0.625rem; padding: 0.5rem 0.625rem; font-size: 0.8125rem; line-height: 1.45; }
.agent-net-unavailable { border: 1px solid var(--hairline); background: var(--fill-track); color: var(--fg-muted); }
.agent-net-notice { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.agent-net-error { margin: 0; border-radius: 0.625rem; background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); padding: 0.5rem 0.625rem; font-size: 0.8125rem; }
.spinning { animation: agent-net-spin 900ms linear infinite; }
@keyframes agent-net-spin { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  .agent-net-message { grid-template-columns: minmax(0, 1fr); }
  .agent-net-action, .agent-net-probe { min-height: 2.75rem; min-width: 2.75rem; }
}
@media (pointer: coarse) {
  .agent-net-action, .agent-net-probe, .agent-net-copy, .agent-net-revoke, .agent-net-icon-button { min-width: 44px; min-height: 44px; }
  .agent-net-field select, .agent-net-message select, .agent-net-message input { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .agent-net-icon-button, .agent-net-probe, .agent-net-action { transition: none; }
  .agent-net-icon-button:active:not(:disabled), .agent-net-probe:active:not(:disabled), .agent-net-action:active:not(:disabled) { transform: none; }
}
.agent-net-peer.is-device-card { flex-wrap: wrap; }
.agent-net-signal { display: inline-flex; align-items: flex-end; gap: 2px; flex: none; }
.agent-net-signal i { width: 5px; border-radius: 1px; background: var(--fill-track); display: block; }
.agent-net-signal i.bar-1 { height: 5px; }
.agent-net-signal i.bar-2 { height: 8px; }
.agent-net-signal i.bar-3 { height: 11px; }
.agent-net-signal i.bar-4 { height: 14px; }
.agent-net-signal i.on { background: var(--accent); }
.agent-net-capabilities { display: flex; flex-wrap: wrap; gap: 0.25rem; flex: 1 1 auto; min-width: 0; }
.agent-net-cap { border-radius: 999px; background: var(--fill-track); color: var(--fg-muted); padding: 0.125rem 0.4375rem; font-size: 0.6875rem; white-space: nowrap; }
.agent-net-offline { display: grid; min-width: 0; gap: 0.5rem; }
.agent-net-offline-toggle { justify-self: start; display: inline-flex; align-items: center; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg-muted); padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; }
.agent-net-offline-toggle:hover { background: var(--fill-hover); color: var(--fg); }
</style>
