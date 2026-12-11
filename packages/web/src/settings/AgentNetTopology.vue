<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Monitor, RadioTower, Router, TabletSmartphone } from "lucide-vue-next";
import { signalBars } from "./signal-meter";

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
  localName?: string;
  selectedId?: string;
  probingId?: string;
  /** Instance id of the peer whose path is mid-save, or empty when idle. */
  savingPathId?: string;
}>();

const emit = defineEmits<{
  select: [peer: TopologyPeer];
  probe: [peer: TopologyPeer];
  savePath: [peer: TopologyPeer, path: string];
  message: [peer: TopologyPeer];
}>();

const { t } = useI18n();

const BASE_RX = 178;
const BASE_RY = 104;
/** Node ring diameter (r=17) — adjacent rings must never overlap. */
const NODE_DIAMETER = 34;
/** Minimum centre gap between neighbouring nodes so the full ring fits. */
const NODE_MIN_GAP = NODE_DIAMETER + 12;
/** Nodes beyond this density push the canvas wider instead of silently dropping peers. */
const DENSE_THRESHOLD = 6;

const onlinePeers = computed(() => props.peers.filter((peer) => peer.online));
/**
 * Every peer in the current list is drawn. When there are more than six,
 * the canvas grows horizontally (and the wrap scrolls) so nodes keep a
 * readable spacing instead of being silently capped.
 */
const placed = computed<PlacedList>(() => {
  const peers = props.peers;
  const count = peers.length;
  const extra = Math.max(0, count - DENSE_THRESHOLD);
  // Grow BOTH radii until neighbouring centres are at least NODE_MIN_GAP
  // apart. The tightest pair on an ellipse sits near the minor-axis ends,
  // where the chord is ~2*ry*sin(pi/n); solve ry from that, then fit rx to
  // keep the ellipse proportion. At 40 peers this forces a wide, tall
  // canvas rather than overlapping rings.
  const chordFor = (radius: number): number => (count > 1 ? 2 * radius * Math.sin(Math.PI / count) : Infinity);
  let ry = BASE_RY + extra * 6;
  if (count > 1 && chordFor(ry) < NODE_MIN_GAP) {
    ry = Math.ceil(NODE_MIN_GAP / (2 * Math.sin(Math.PI / count)));
  }
  let rx = Math.max(BASE_RX + extra * 28, Math.ceil(ry * (BASE_RX / BASE_RY)));
  if (count > 1 && chordFor(rx) < NODE_MIN_GAP) {
    rx = Math.ceil(NODE_MIN_GAP / (2 * Math.sin(Math.PI / count)));
  }
  // Verify the true minimum neighbour distance on the ellipse; widen both
  // radii (keeping aspect) until the closest pair clears the ring diameter.
  const distance = (a: number, b: number): number => Math.hypot(Math.cos(a) * rx - Math.cos(b) * rx, Math.sin(a) * ry - Math.sin(b) * ry);
  for (let guard = 0; guard < 64 && count > 1; guard += 1) {
    let minGap = Infinity;
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2;
      const b = ((i + 1) / count) * Math.PI * 2;
      minGap = Math.min(minGap, distance(a, b));
    }
    if (minGap >= NODE_MIN_GAP) break;
    const scale = NODE_MIN_GAP / Math.max(minGap, 1);
    rx = Math.ceil(rx * scale) + 2;
    ry = Math.ceil(ry * scale) + 2;
  }
  const padX = NODE_DIAMETER + 8;
  const padTop = 26;
  const padBottom = 78;
  const width = Math.ceil(rx * 2 + padX * 2);
  const height = Math.ceil(ry * 2 + padTop + padBottom);
  const cx = width / 2;
  const cy = padTop + ry;
  const items = peers.map((peer, index) => {
    const angle = count <= 0 ? 0 : (index / count) * Math.PI * 2 - Math.PI / 2;
    const x = count <= 0 ? cx : cx + Math.cos(angle) * rx;
    const y = count <= 0 ? cy : cy + Math.sin(angle) * ry;
    return {
      peer,
      x,
      y,
      mx: (cx + x) / 2,
      my: (cy + y) / 2,
      pathKind: pathKindOf(peer),
    };
  });
  return Object.assign(items, { width, height, cx, cy }) as PlacedList;
});
const canvasWidth = computed(() => placed.value.width);
const canvasHeight = computed(() => placed.value.height);
const canvasCx = computed(() => placed.value.cx);
const canvasCy = computed(() => placed.value.cy);

/**
 * Live horizontal viewport of the scroll container, in canvas units.
 * The SVG scales as width:100% with an intrinsic pixel width, so canvas
 * units map 1:1 onto element pixels once laid out (scale = 1); before
 * layout in jsdom the element rect is empty and the whole canvas counts
 * as visible (nothing hidden, nothing claimed).
 */
const scrollEl = ref<HTMLElement | null>(null);
const viewport = ref({ clientWidth: 0, scrollLeft: 0 });
function measureViewport(): void {
  const el = scrollEl.value;
  if (!el) return;
  const clientWidth = el.clientWidth || el.getBoundingClientRect?.().width || 0;
  viewport.value = { clientWidth, scrollLeft: el.scrollLeft || 0 };
}
let resizeObserver: globalThis.ResizeObserver | null = null;
function onScroll(): void { measureViewport(); }
/**
 * The scroll container only exists once peers arrive (v-if), so it must be
 * measured and observed AFTER the patch that creates it — flush: "post".
 * onMounted alone misses first paint when peers arrive late, and a pre-flush
 * watch would read scrollEl while it is still null. This also re-measures
 * after later patches (peer updates, window resizes via the observer).
 */
watch(scrollEl, (el) => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (el && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => measureViewport());
    resizeObserver.observe(el);
  }
  void nextTick(measureViewport);
}, { flush: "post" });
watch(placed, () => { void nextTick(measureViewport); }, { flush: "post" });
onBeforeUnmount(() => { resizeObserver?.disconnect(); });
/**
 * Peers whose full ring sits outside the container's current horizontal
 * viewport. A ring counted only when the centre is in view would call a
 * half-clipped ring "visible"; the radius is included so partially
 * visible rings count as outside. Vertical overflow never counts.
 */
const overflowCount = computed(() => {
  const { clientWidth, scrollLeft } = viewport.value;
  if (clientWidth <= 0) return 0;
  const left = scrollLeft;
  const right = scrollLeft + clientWidth;
  const radius = 17;
  return placed.value.filter((item) => item.x - radius < left || item.x + radius > right).length;
});
const selected = computed(() => props.peers.find((peer) => peer.instanceId === props.selectedId));

interface PlacedPeer {
  peer: TopologyPeer;
  x: number;
  y: number;
  mx: number;
  my: number;
  pathKind: "lan" | "p2p" | "relay" | "offline";
}

/** Geometry the computed `placed` list carries alongside the items. */
type PlacedList = PlacedPeer[] & { width: number; height: number; cx: number; cy: number };

function pathKindOf(peer: TopologyPeer): PlacedPeer["pathKind"] {
  if (!peer.online) return "offline";
  const path = peer.activePath || peer.preferredPath || "";
  if (path === "direct-lan" || path === "lan") return "lan";
  if (path === "webrtc-p2p" || path === "webrtc" || path === "p2p") return "p2p";
  if (path === "relay") return "relay";
  return "lan";
}

function pathClass(kind: PlacedPeer["pathKind"]): string {
  return `topo-link is-${kind}`;
}

function latencyText(peer: TopologyPeer): string {
  return typeof peer.latencyMs === "number" && Number.isFinite(peer.latencyMs) ? `${latencyMs(peer)} ms` : "—";
}

function latencyMs(peer: TopologyPeer): number {
  return Math.round(peer.latencyMs ?? 0);
}

function signalLabel(peer: TopologyPeer): string {
  switch (signalBars(peer)) {
    case 4: return t("agentNet.signalExcellent");
    case 3: return t("agentNet.signalGood");
    case 2: return t("agentNet.signalFair");
    case 1: return t("agentNet.signalWeak");
    default: return t("agentNet.signalUnknown");
  }
}

function peerIcon(peer: TopologyPeer) {
  const platform = (peer.platform ?? "").toLowerCase();
  if (platform.includes("android") || platform.includes("ios") || platform.includes("mobile")) return TabletSmartphone;
  if (platform.includes("router") || platform.includes("relay") || platform.includes("hub")) return Router;
  return Monitor;
}

function shortName(peer: TopologyPeer): string {
  const name = peer.name || peer.instanceId;
  return name.length > 14 ? `${name.slice(0, 13)}…` : name;
}
</script>

<template>
  <div v-if="peers.length" class="topology" data-test="agent-net-topology">
    <div ref="scrollEl" class="topo-scroll" @scroll="onScroll">
      <svg class="topo-canvas" :viewBox="`0 0 ${canvasWidth} ${canvasHeight}`" :style="{ minWidth: `${canvasWidth}px` }" role="img" :aria-label="t('agentNet.topologyTitle')">
        <line
          v-for="item in placed"
          :key="`link-${item.peer.instanceId}`"
          :x1="canvasCx" :y1="canvasCy" :x2="item.x" :y2="item.y"
          :class="[pathClass(item.pathKind), { selected: selectedId === item.peer.instanceId }]"
        />
        <g v-for="item in placed" :key="`lat-${item.peer.instanceId}`" class="topo-latency">
          <rect :x="item.mx - 24" :y="item.my - 9" width="48" height="18" rx="9" />
          <text :x="item.mx" :y="item.my + 4" text-anchor="middle">{{ latencyText(item.peer) }}</text>
        </g>
        <g
          v-for="item in placed"
          :key="item.peer.instanceId"
          class="topo-node"
          :class="{ online: item.peer.online, selected: selectedId === item.peer.instanceId }"
          role="button"
          tabindex="0"
          :data-test="`agent-net-topo-node-${item.peer.instanceId}`"
          :aria-label="`${shortName(item.peer)} · ${latencyText(item.peer)}`"
          @click="emit('select', item.peer)"
          @keydown.enter.prevent="emit('select', item.peer)"
          @keydown.space.prevent="emit('select', item.peer)"
        >
          <circle :cx="item.x" :cy="item.y" r="17" class="topo-node-ring" />
          <circle :cx="item.x" :cy="item.y" r="13" class="topo-node-body" />
          <foreignObject :x="item.x - 8" :y="item.y - 8" width="16" height="16">
            <span class="topo-node-icon"><component :is="peerIcon(item.peer)" :size="13" /></span>
          </foreignObject>
          <text :x="item.x" :y="item.y + 30" text-anchor="middle" class="topo-node-name">{{ shortName(item.peer) }}</text>
        </g>
        <g class="topo-hub">
          <circle :cx="canvasCx" :cy="canvasCy" r="30" class="topo-hub-ring" />
          <circle :cx="canvasCx" :cy="canvasCy" r="25" class="topo-hub-body" />
          <foreignObject :x="canvasCx - 10" :y="canvasCy - 10" width="20" height="20">
            <span class="topo-hub-icon"><RadioTower :size="17" /></span>
          </foreignObject>
          <text :x="canvasCx" :y="canvasCy + 44" text-anchor="middle" class="topo-hub-name">{{ localName || t("agentNet.topologyHub") }}</text>
          <text :x="canvasCx" :y="canvasCy + 58" text-anchor="middle" class="topo-hub-sub">{{ t("agentNet.topologyOnlinePeers", { count: onlinePeers.length }) }}</text>
        </g>
      </svg>
    </div>
    <p v-if="overflowCount > 0" class="topo-overflow-note" data-test="agent-net-topo-overflow-note" role="status">{{ t("agentNet.topologyOverflow", { count: overflowCount }) }}</p>

    <div v-if="selected" class="topo-inspector" data-test="agent-net-peer-inspector">
      <div class="topo-inspector-head">
        <div class="min-w-0">
          <strong :title="selected.name || selected.instanceId">{{ selected.name || selected.instanceId }}</strong>
          <small>{{ selected.platform || selected.instanceId }} · {{ latencyText(selected) }}</small>
        </div>
        <span class="topo-signal" :data-test="`agent-net-signal-${selected.instanceId}`" :title="signalLabel(selected)" :aria-label="signalLabel(selected)">
          <i v-for="bar in 4" :key="bar" :class="[`bar-${bar}`, { on: signalBars(selected) >= bar }]" />
        </span>
      </div>
      <div v-if="selected.capabilities?.length" class="topo-capabilities">
        <span>{{ t("agentNet.capabilities") }}:</span>
        <span v-for="cap in selected.capabilities" :key="cap" class="topo-cap">{{ cap }}</span>
      </div>
      <div class="topo-actions">
        <button type="button" class="topo-action" :data-test="`agent-net-inspector-probe-${selected.instanceId}`" :disabled="probingId === selected.instanceId" @click="emit('probe', selected)">{{ t("agentNet.probePeer") }}</button>
        <button type="button" class="topo-action" :data-test="`agent-net-inspector-message-${selected.instanceId}`" @click="emit('message', selected)">{{ t("agentNet.setAsMessageTarget") }}</button>
        <label class="topo-path-field">
          <span>{{ t("agentNet.setPathForPeer") }}</span>
          <select
            :value="selected.preferredPath || 'auto'"
            :data-test="`agent-net-inspector-path-${selected.instanceId}`"
            :disabled="savingPathId === selected.instanceId"
            :aria-busy="savingPathId === selected.instanceId"
            @change="emit('savePath', selected, ($event.target as HTMLSelectElement).value)"
          >
            <option value="auto">{{ t("agentNet.pathAuto") }}</option>
            <option value="direct-lan">{{ t("agentNet.pathLan") }}</option>
            <option value="webrtc-p2p">{{ t("agentNet.pathP2p") }}</option>
            <option value="relay">{{ t("agentNet.pathRelay") }}</option>
          </select>
        </label>
      </div>
    </div>
  </div>
</template>

<style scoped>
.topology { display: grid; min-width: 0; gap: 0.625rem; }
.topo-scroll { min-width: 0; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; padding-bottom: 0.25rem; }
.topo-canvas { display: block; width: 100%; height: auto; }
.topo-overflow-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.topo-link { stroke-width: 2; }
.topo-link.is-lan { stroke: #38a169; }
.topo-link.is-p2p { stroke: #319795; }
.topo-link.is-relay { stroke: #5b5bd6; }
.topo-link.is-offline { stroke: var(--fg-muted); stroke-dasharray: 5 5; opacity: 0.55; }
.topo-link.selected { stroke-width: 3.5; }
.topo-latency rect { fill: var(--raised); stroke: var(--hairline); }
.topo-latency text { fill: var(--fg-muted); font-size: 9px; font-variant-numeric: tabular-nums; }
.topo-node { cursor: pointer; outline: none; }
.topo-node-ring { fill: none; stroke: var(--hairline-strong); stroke-width: 2; }
.topo-node.online .topo-node-ring { stroke: var(--accent); }
.topo-node.selected .topo-node-ring { stroke-width: 3.5; }
.topo-node:focus-visible .topo-node-ring { stroke: var(--accent); stroke-width: 3; }
.topo-node-body { fill: var(--raised); stroke: var(--hairline); }
.topo-node-icon, .topo-hub-icon { display: grid; place-items: center; width: 100%; height: 100%; color: var(--fg); }
.topo-node-name { fill: var(--fg); font-size: 10px; font-weight: 600; }
.topo-hub-ring { fill: none; stroke: var(--accent); stroke-width: 2; opacity: 0.55; }
.topo-hub-body { fill: var(--accent); }
.topo-hub-icon { color: var(--on-accent); }
.topo-hub-name { fill: var(--fg); font-size: 11px; font-weight: 700; }
.topo-hub-sub { fill: var(--fg-muted); font-size: 9px; }
.topo-inspector { display: grid; min-width: 0; gap: 0.5rem; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--surface); padding: 0.625rem; }
.topo-inspector-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-width: 0; }
.topo-inspector-head strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8125rem; }
.topo-inspector-head small { color: var(--fg-muted); font-size: 0.6875rem; }
.topo-signal { display: inline-flex; align-items: flex-end; gap: 2px; flex: none; padding: 0.25rem; }
.topo-signal i { width: 5px; border-radius: 1px; background: var(--fill-track); display: block; }
.topo-signal i.bar-1 { height: 5px; }
.topo-signal i.bar-2 { height: 8px; }
.topo-signal i.bar-3 { height: 11px; }
.topo-signal i.bar-4 { height: 14px; }
.topo-signal i.on { background: var(--accent); }
.topo-capabilities { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; min-width: 0; }
.topo-cap { border-radius: 999px; background: var(--fill-track); padding: 0.125rem 0.4375rem; }
.topo-actions { display: flex; flex-wrap: wrap; align-items: end; gap: 0.5rem; min-width: 0; }
.topo-action { display: inline-flex; align-items: center; justify-content: center; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg); padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.topo-action:hover:not(:disabled) { background: var(--fill-hover); }
.topo-action:active:not(:disabled) { transform: scale(0.97); }
.topo-action:disabled { opacity: 0.5; cursor: default; }
.topo-path-field { display: grid; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.topo-path-field select { min-width: 0; min-height: 2rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.375rem 0.5rem; color: var(--fg); font: inherit; font-size: 0.8125rem; }
@media (pointer: coarse) {
  .topo-action, .topo-path-field select { min-width: 44px; min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .topo-action { transition: none; }
  .topo-action:active:not(:disabled) { transform: none; }
}
</style>
