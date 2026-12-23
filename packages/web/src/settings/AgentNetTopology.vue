<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Monitor, RadioTower, Router, TabletSmartphone } from "lucide-vue-next";
import { TOPOLOGY_MAX_NODES, topologyLayout } from "./agent-net-view-model";

export interface TopologyPeer {
  instanceId: string;
  name?: string;
  online?: boolean;
  platform?: string;
  capabilities?: string[];
  preferredPath?: string;
  activePath?: string;
  latencyMs?: number | null;
  lastSeenAt?: string | number;
}

const props = defineProps<{
  peers: TopologyPeer[];
  localId?: string;
  localName?: string;
  selectedId?: string;
}>();

const emit = defineEmits<{ select: [peer: TopologyPeer] }>();

const { t } = useI18n();

/** Only the first N peers are drawn; the rest are named in one muted line. */
const shown = computed(() => props.peers.slice(0, TOPOLOGY_MAX_NODES));
const hiddenCount = computed(() => Math.max(0, props.peers.length - shown.value.length));
const layout = computed(() => topologyLayout(shown.value.length));
const onlineCount = computed(() => shown.value.filter((peer) => peer.online === true).length);

const placed = computed(() => {
  const { cx, cy, rx, ry, width, height } = layout.value;
  const count = shown.value.length;
  return shown.value.map((peer, index) => {
    const angle = (index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2;
    // A lone peer still takes the ring's top slot. Pinning it to the hub centre
    // buried its ring under the hub and collapsed the link to zero length.
    const x = cx + Math.cos(angle) * rx;
    const y = cy + Math.sin(angle) * ry;
    return {
      peer,
      x,
      y,
      // A centred label on the outermost column would run past the viewBox, so
      // every label is clamped inwards; the ring stays the only moving part.
      labelX: Math.min(Math.max(x, 44), Math.max(width - 44, 44)),
      labelY: Math.min(y + 31, height - 26),
      selected: Boolean(props.selectedId) && props.selectedId === peer.instanceId,
    };
  });
});

function latencyText(peer: TopologyPeer): string {
  return typeof peer.latencyMs === "number" && Number.isFinite(peer.latencyMs) ? `${Math.round(peer.latencyMs)} ms` : "—";
}

/** Device name, never a raw UUID: fall back to an 8-char id prefix. */
function fullName(peer: TopologyPeer): string {
  return peer.name || peer.instanceId.slice(0, 8);
}

/** Rendered SVG label: capped so two long names can never overlap. */
function shortName(peer: TopologyPeer): string {
  const name = fullName(peer);
  return name.length > 12 ? `${name.slice(0, 11)}…` : name;
}

function peerIcon(peer: TopologyPeer) {
  const platform = (peer.platform ?? "").toLowerCase();
  if (platform.includes("android") || platform.includes("ios") || platform.includes("mobile")) return TabletSmartphone;
  if (platform.includes("router") || platform.includes("relay") || platform.includes("hub")) return Router;
  return Monitor;
}
</script>

<template>
  <div v-if="peers.length" class="topology" data-test="agent-net-topology">
    <svg
      class="topo-canvas"
      :viewBox="`0 0 ${layout.width} ${layout.height}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="t('agentNet.topologyTitle')"
    >
      <line
        v-for="item in placed"
        :key="`link-${item.peer.instanceId}`"
        class="topo-link"
        :class="{ offline: !item.peer.online, selected: item.selected }"
        :x1="layout.cx"
        :y1="layout.cy"
        :x2="item.x"
        :y2="item.y"
      />

      <g
        v-for="item in placed"
        :key="item.peer.instanceId"
        class="topo-node"
        :class="{ offline: !item.peer.online, selected: item.selected }"
        role="button"
        tabindex="0"
        :data-test="`agent-net-topo-node-${item.peer.instanceId}`"
        :aria-current="item.selected ? 'true' : undefined"
        :aria-label="`${fullName(item.peer)} · ${latencyText(item.peer)}`"
        @click="emit('select', item.peer)"
        @keydown.enter.prevent="emit('select', item.peer)"
        @keydown.space.prevent="emit('select', item.peer)"
      >
        <title>{{ fullName(item.peer) }}</title>
        <!-- The whole node block is one hit target: ring plus its label, no dead gap. -->
        <rect
          :x="item.x - 25"
          :y="item.y - 20"
          :width="50"
          :height="item.labelY + 22 - (item.y - 20)"
          class="topo-node-hit"
        />
        <circle :cx="item.x" :cy="item.y" r="13" class="topo-node-ring" />
        <circle :cx="item.x" :cy="item.y" r="11" class="topo-node-body" />
        <circle v-if="item.peer.online" :cx="item.x + 8" :cy="item.y - 8" r="2.5" class="topo-node-dot" />
        <foreignObject :x="item.x - 7" :y="item.y - 7" width="14" height="14">
          <span class="topo-node-icon"><component :is="peerIcon(item.peer)" :size="12" /></span>
        </foreignObject>
        <text :x="item.labelX" :y="item.labelY" text-anchor="middle" class="topo-node-name">{{ shortName(item.peer) }}</text>
        <text :x="item.labelX" :y="item.labelY + 15" text-anchor="middle" class="topo-node-latency">{{ latencyText(item.peer) }}</text>
      </g>

      <g class="topo-hub">
        <circle :cx="layout.cx" :cy="layout.cy" r="18" class="topo-hub-ring" />
        <circle :cx="layout.cx" :cy="layout.cy" r="15" class="topo-hub-body" />
        <foreignObject :x="layout.cx - 8" :y="layout.cy - 8" width="16" height="16">
          <span class="topo-hub-icon"><RadioTower :size="14" /></span>
        </foreignObject>
        <text :x="layout.cx" :y="layout.cy + 35" text-anchor="middle" class="topo-hub-name">{{ localName || t("agentNet.topologyHub") }}</text>
        <text :x="layout.cx" :y="layout.cy + 50" text-anchor="middle" class="topo-hub-sub">{{ t("agentNet.topologyOnlinePeers", { count: onlineCount }) }}</text>
      </g>
    </svg>
    <p v-if="hiddenCount" class="topo-overflow-note" data-test="agent-net-topo-overflow-note" role="status">
      {{ t("agentNet.topologyOverflow", { count: hiddenCount }) }}
    </p>
  </div>
</template>

<style scoped>
.topology { display: grid; min-width: 0; justify-items: center; gap: 0.375rem; }
.topo-canvas { display: block; width: 100%; height: auto; max-width: 340px; max-height: 240px; margin-inline: auto; }
.topo-overflow-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.topo-link { stroke: var(--fg-muted); stroke-width: 1.5; stroke-opacity: 0.45; }
.topo-link.offline { stroke-dasharray: 4 4; stroke-opacity: 0.3; }
.topo-link.selected { stroke: var(--accent); stroke-opacity: 1; stroke-width: 2; }
.topo-node { cursor: pointer; outline: none; }
.topo-node-hit { fill: transparent; pointer-events: all; }
.topo-node-ring { fill: none; stroke: var(--hairline-strong); stroke-width: 1.5; }
.topo-node.offline .topo-node-ring { stroke-dasharray: 3 3; }
.topo-node.selected .topo-node-ring { stroke: var(--accent); stroke-width: 2; }
.topo-node:focus-visible .topo-node-ring { stroke: var(--accent); stroke-width: 2.5; }
.topo-node-body { fill: var(--raised); }
.topo-node-dot { fill: rgb(var(--c-run)); }
.topo-node-icon, .topo-hub-icon { display: grid; width: 100%; height: 100%; place-items: center; color: var(--fg-muted); }
.topo-node.selected .topo-node-icon { color: var(--fg); }
.topo-node-name { fill: var(--fg); font-size: 12px; font-weight: 500; }
.topo-node.offline .topo-node-name { fill: var(--fg-muted); }
.topo-node-latency { fill: var(--fg-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.topo-hub-ring { fill: none; stroke: var(--hairline-strong); stroke-width: 1.5; }
.topo-hub-body { fill: var(--surface); }
.topo-hub-icon { color: var(--fg); }
.topo-hub-name { fill: var(--fg); font-size: 12px; font-weight: 600; }
.topo-hub-sub { fill: var(--fg-muted); font-size: 12px; }
@media (max-width: 640px) {
  .topology { justify-items: stretch; }
  .topo-canvas { max-width: 100%; max-height: none; }
}
</style>
