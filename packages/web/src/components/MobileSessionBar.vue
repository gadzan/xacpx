<script setup lang="ts">
import { computed } from "vue";
import { ArrowLeft, MoreHorizontal } from "lucide-vue-next";
import { useI18n } from "vue-i18n";
import { useInstancesStore } from "../stores/instances";
import { backInFlight } from "../lib/mobile-back";
import AgentIcon from "./AgentIcon.vue";
import MobileSplitPagesButton from "./MobileSplitPagesButton.vue";

/** The `<lg` session bar: one 52px row with ← , the quick-switch title capsule
 *  and ⋯. Shared by the single-pane dashboard and by each page of a multi-column
 *  mobile workbench, so a Session page always carries exactly the same chrome
 *  wherever it appears. `splitPrimary` is the layout key it belongs to — the page
 *  counter appears on its own once that layout holds more than one page. */
const props = defineProps<{
  instanceId: string;
  sessionAlias: string;
  /** This session's branch, resolved by the caller (per page vs. the selection). */
  branch?: string | null;
  /** Layout key for the page counter; omit to never render it. */
  splitPrimary?: string | null;
}>();
const emit = defineEmits<{ back: []; quickSwitch: []; more: [] }>();

const { t } = useI18n();
const instances = useInstancesStore();

const sessionRow = computed(() => instances.findSessionRow(props.instanceId, props.sessionAlias));
const driver = computed(() =>
  sessionRow.value?.driver
  ?? instances.byId(props.instanceId)?.agents.find((a) => a.name === sessionRow.value?.agent)?.driver,
);
/** "instance · agent · branch". Missing parts are skipped, so the separator never
 *  leads and never doubles. */
const subtitle = computed(() => {
  const parts: string[] = [];
  const name = instances.byId(props.instanceId)?.name;
  if (name) parts.push(name);
  if (sessionRow.value?.agent) parts.push(sessionRow.value.agent);
  if (props.branch) parts.push(props.branch);
  return parts.join(" · ");
});
</script>

<template>
  <div data-test="mobile-session-bar"
       class="flex h-[calc(3.25rem+env(safe-area-inset-top))] shrink-0 items-center gap-1.5 bg-bg px-2 pt-[env(safe-area-inset-top)] lg:hidden">
    <button type="button" data-test="mobile-back" :aria-label='t("nav.back")' :title='t("nav.back")' :disabled="backInFlight"
            class="glass-control grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
            @click="emit('back')"><ArrowLeft :size="20" /></button>
    <!-- The title is the quick-switch trigger (<lg): one glass capsule holding the
         driver icon and both title lines, the same shape as the Direct and Group
         bars. -->
    <button type="button" data-test="mobile-session-title" :aria-label='t("quickSwitch.title")'
            class="glass-control flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-full py-1 pl-1 pr-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            @click="emit('quickSwitch')">
      <span class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-2">
        <AgentIcon :driver="driver" :title="sessionRow?.agent" :size="18" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="w-full truncate text-xs font-semibold text-fg">{{ sessionRow?.displayName || sessionAlias }}</span>
        <span data-test="mobile-session-subtitle" class="w-full truncate text-xs text-fg-muted">{{ subtitle }}</span>
      </span>
    </button>
    <MobileSplitPagesButton v-if="splitPrimary" :primary="splitPrimary" />
    <button type="button" data-test="mobile-more" :aria-label='t("common.more")'
            class="glass-control grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            @click="emit('more')"><MoreHorizontal :size="20" /></button>
  </div>
</template>
