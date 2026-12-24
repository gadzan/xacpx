<script setup lang="ts">
import { computed, ref } from "vue";
import { listTabKinds } from "./registry";
import type { RightSidebarTabKind, RightSidebarTabState, TeamMemberTabInfo } from "./types";
import TabBar from "./TabBar.vue";
import EmptyState from "./EmptyState.vue";

const props = withDefaults(defineProps<{
  tabs: RightSidebarTabState[];
  activeTabId: string | null;
  width: number;
  maximized: boolean;
  locale?: string;
  /** False while no conversation is open: scope-bound kinds leave the add entries. */
  hasScope?: boolean;
  /** Kinds whose plugin gate is closed: they leave the add entries, while an
   *  already-restored tab still renders its own unavailable body. This is the
   *  older, softer gate and is kept byte-compatible. */
  hiddenKinds?: RightSidebarTabKind[];
  /** Kinds whose plugin is disabled on this instance: they leave the add entries
   *  AND their already-open tabs are truly unmounted, so every subscription
   *  inside them is released. The tab rows themselves stay in storage, which is
   *  what lets a re-enable restore them in place. */
  gatedKinds?: RightSidebarTabKind[];
  /** Live team members (with state/avatar) for member tabs and reopen actions. */
  teamMembers?: TeamMemberTabInfo[];
  /** False when no agent is available to create a Worker. */
  canCreateMember?: boolean;
  createMemberReason?: string;
  canSavePreset?: boolean;
  /** False when the plugin that owns team surfaces is disabled: member rows,
   *  hidden-member reopen entries and the "create a Worker" entry all leave,
   *  while scope-bound kernel kinds keep working exactly as before. */
  teamActions?: boolean;
}>(), {
  hasScope: true,
  hiddenKinds: () => [],
  gatedKinds: () => [],
  teamMembers: () => [],
  canCreateMember: true,
  createMemberReason: "",
  canSavePreset: false,
  teamActions: true,
});

/** Kinds the add entries may offer right now. Global kinds (files, terminals)
 *  always stay; the rest need a host conversation to act on. A gated kind also
 *  leaves the add entries — offering to open a surface whose plugin is off
 *  would only produce an empty body. */
const availableKinds = computed(() => listTabKinds().filter((meta) => (
  (!meta.requiresScope || props.hasScope)
  && !props.hiddenKinds.includes(meta.kind)
  && !props.gatedKinds.includes(meta.kind)
)));

/** Tabs that may render: a gated kind's open tab is filtered out of the loop,
 *  which is what actually unmounts it. The stored row is untouched, so
 *  clearing the gate brings the same tab back at the same position. */
const renderedTabs = computed(() => (
  props.gatedKinds.length === 0
    ? props.tabs
    : props.tabs.filter((tab) => !props.gatedKinds.includes(tab.kind))
));

const emit = defineEmits<{
  activate: [tabId: string];
  close: [tabId: string];
  "close-others": [tabId: string];
  "close-all": [];
  reorder: [payload: { from: number; to: number }];
  add: [kind: RightSidebarTabKind];
  "create-worker": [];
  "open-presets": [];
  "save-team-template": [];
  "pick-member": [];
  "reopen-member": [member: TeamMemberTabInfo];
  "configure-agents": [];
  "toggle-maximize": [];
  collapse: [];
  resize: [width: number];
  "resize-end": [];
  "tab-patch-state": [tabId: string, patch: Record<string, unknown>];
  "tab-title-change": [tabId: string, title: string];
}>();

const root = ref<HTMLElement | null>(null);
const resizing = ref(false);
let startRight = 0;

const zh = computed(() => (props.locale ?? "en").startsWith("zh"));
const ui = (cn: string, en: string): string => (zh.value ? cn : en);

function beginResize(event: PointerEvent): void {
  if (props.maximized) return;
  const element = root.value;
  if (!element) return;
  resizing.value = true;
  startRight = element.getBoundingClientRect().right;
  (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function duringResize(event: PointerEvent): void {
  if (!resizing.value) return;
  emit("resize", startRight - event.clientX);
}

function endResize(event: PointerEvent): void {
  if (!resizing.value) return;
  resizing.value = false;
  (event.target as HTMLElement).releasePointerCapture?.(event.pointerId);
  // One durable value per drag: the host writes storage here, not per move.
  emit("resize-end");
}

/** Tab bodies (Wave 2/3) patch their own state and title through these. */
function patchStateFor(tabId: string, patch: Record<string, unknown>): void {
  emit("tab-patch-state", tabId, patch);
}

function changeTitleFor(tabId: string, title: string): void {
  emit("tab-title-change", tabId, title);
}
</script>

<template>
  <section
    ref="root"
    class="rsb"
    :class="{ 'is-maximized': maximized, 'is-resizing': resizing }"
    :style="maximized ? undefined : { width: `${width}px` }"
    :data-test="`right-sidebar`"
    :data-maximized="maximized ? 'true' : undefined"
    :aria-label="ui('右侧栏', 'Right sidebar')"
  >
    <div
      class="rsb-resize"
      data-test="right-sidebar-resize"
      role="separator"
      aria-orientation="vertical"
      :aria-label="ui('调整右侧栏宽度', 'Resize the right sidebar')"
      :aria-valuenow="width"
      tabindex="0"
      @pointerdown="beginResize"
      @pointermove="duringResize"
      @pointerup="endResize"
      @pointercancel="endResize"
    />
    <TabBar
      :tabs="tabs"
      :active-tab-id="activeTabId"
      :locale="locale"
      :kinds="availableKinds"
      :members="teamMembers"
      :can-create-member="canCreateMember"
      :create-member-reason="createMemberReason"
      :has-scope="hasScope && teamActions"
      :can-save-preset="canSavePreset"
      :maximized="maximized"
      @activate="emit('activate', $event)"
      @close="emit('close', $event)"
      @close-others="emit('close-others', $event)"
      @close-all="emit('close-all')"
      @reorder="emit('reorder', $event)"
      @add="emit('add', $event)"
      @create-worker="emit('create-worker')"
      @open-presets="emit('open-presets')"
      @save-team-template="emit('save-team-template')"
      @pick-member="emit('pick-member')"
      @reopen-member="emit('reopen-member', $event)"
      @configure-agents="emit('configure-agents')"
      @toggle-maximize="emit('toggle-maximize')"
      @collapse="emit('collapse')"
    />
    <div class="rsb-body">
      <EmptyState
        v-if="!renderedTabs.length"
        :kinds="availableKinds"
        :locale="locale"
        :can-create-member="canCreateMember"
        :create-member-reason="createMemberReason"
        :has-scope="hasScope && teamActions"
        :can-save-preset="canSavePreset"
        @pick="emit('add', $event)"
        @create-worker="emit('create-worker')"
        @open-presets="emit('open-presets')"
        @save-team-template="emit('save-team-template')"
        @pick-member="emit('pick-member')"
        @configure-agents="emit('configure-agents')"
      />
      <template v-else>
        <!-- Every tab body stays mounted: switching tabs only swaps v-show, so a
             live terminal, a scroll position or a file tree keeps its state.
             Closing a tab removes it here and unmounts its body. -->
        <div
          v-for="tab in renderedTabs"
          v-show="tab.id === activeTabId"
          :key="tab.id"
          class="rsb-pane"
          :data-test="`right-sidebar-pane`"
          :data-kind="tab.kind"
          :data-tab-id="tab.id"
        >
          <slot
            name="body"
            :tab="tab"
            :active="tab.id === activeTabId"
            :patch-state="(patch: Record<string, unknown>) => patchStateFor(tab.id, patch)"
            :change-title="(title: string) => changeTitleFor(tab.id, title)"
          />
        </div>
      </template>
      <!-- Persistent live surfaces (terminals) live in a stable slot so a tab
           or conversation switch only toggles visibility, never moves or
           remounts their DOM. -->
      <slot name="terminals" />
    </div>
  </section>
</template>

<style scoped>
.rsb {
  position: relative;
  display: flex;
  flex: none;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border-left: 1px solid var(--hairline);
  background: var(--surface);
}
.rsb.is-maximized { flex: 1 1 auto; width: auto !important; }
.rsb.is-resizing { user-select: none; }
.rsb-body {
  /* One stacking context for every tab body, kept under the tab bar so menus
     that open from the bar stay on top. */
  position: relative;
  z-index: 1;
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
}
.rsb-pane {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
}
.rsb-resize {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  z-index: 5;
  width: 7px;
  cursor: col-resize;
  touch-action: none;
}
.rsb-resize::after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 1px;
  background: transparent;
  content: "";
  transition: background 120ms ease;
}
.rsb-resize:hover::after,
.rsb.is-resizing .rsb-resize::after { background: var(--accent); }
.rsb-resize:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
@media (prefers-reduced-motion: reduce) {
  .rsb-resize::after { transition: none; }
}
</style>
