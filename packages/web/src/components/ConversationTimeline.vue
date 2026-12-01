<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import DispatchedSessionCard from "./DispatchedSessionCard.vue";
import { useSplitLayoutStore } from "../stores/split-layout";
import { useChatStore } from "../stores/chat";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useGroupsStore } from "../stores/groups";
import { GitFork, Loader2, MessagesSquare } from "lucide-vue-next";
import type { ConversationMessageDto, ConversationTimelineDto, PeerMessageHistoryEntry, TopicForkDto } from "@ganglion/xacpx-relay-protocol";
import TimelineRow from "./TimelineRow.vue";
import TranscriptJumpLatest from "./TranscriptJumpLatest.vue";
import { peerCapsuleOwner } from "../lib/timeline-peer";
import { peerReceiptToHistoryEntry } from "../lib/peer-receipt";
import ConversationSkeleton from "./ConversationSkeleton.vue";
import {
  buildTimelineRows,
  timelineHasMoreBefore,
  type RoomView,
  type TimelineLiveTurn,
  type TimelineMessageEntry,
  type TimelineRow as TimelineRowType,
} from "../lib/room-view";
function dispatchedMessageOf(row: TimelineRowType): ConversationMessageDto | null {
  if (row.kind !== "message") return null;
  return row.entry.message.dispatchedSession ? row.entry.message : null;
}

/**
 * The single conversation timeline (design §8.1): Direct and Group render this
 * exact component. The durable projection decides the rows; this component only
 * merges the client's live overlay and drops the empty settlement evidence
 * bubble (the read model keeps that row).
 *
 * Scroll behaviour: bottom-pinned while the reader is there, a prepend anchor
 * when older history is loaded, and an
 * explicit "jump to latest" once they scroll up.
 */
const props = defineProps<{
  room: RoomView;
  timeline: ConversationTimelineDto | null;
  /** Unpersisted streamed text, keyed by MemberTurn (design §4.3 invariant 7). */
  liveOverlay?: TimelineLiveTurn[];
  /** The room itself is not resolved yet (capabilities probing, the Topic still
   *  loading). Distinct from `loading`, which covers a first page in flight for a
   *  room we already know. While this is true the pane does not yet know whether the
   *  room is empty, so it must not say so. */
  pending?: boolean;
  /** The feed's own first-page flag; it also covers a refetch of a room that has no
   *  rows yet, where the empty state would be a guess for the duration. */
  loading?: boolean;
  loadingOlder?: boolean;
  error?: string | null;
  /** Shown when the room has no rows at all. */
  emptyHint?: string | null;
  /** Extra scroll-padding for the pane's floating identity bar. */
  topInsetClass?: string;
  /** Margin for the fork banner, which sits in flow above the scroller: without
   *  it a floating identity bar would cover the banner's own text. */
  bannerInsetClass?: string;
  isRunQueued?: (runId: string | undefined) => boolean;
  /** Async loader; the component keeps the prepend anchor while it runs. */
  loadOlder?: () => Promise<void> | void;
  /** Present when this room is a fork; renders the banner above the scroller. */
  forkedFrom?: TopicForkDto | null;
  /** False once the source Topic is gone, so the jump-to-source link is dropped. */
  forkSourceAvailable?: boolean;
  /** Present when a message row may cut a fork boundary at its own seq. Absent
   *  hides the per-row control (old core, peer-scope Topic, other Topic). */
  forkMessage?: (messageId: string) => void;
  /** Group rooms keep each speaker's avatar and name at every breakpoint. */
  keepMobileIdentity?: boolean;
  /** When set, scroll position persists per pane via the split-layout store. */
  scrollPaneKey?: string;
}>();

const emit = defineEmits<{
  loadOlder: [];
  openDetail: [payload: { runId?: string; memberTurnId?: string }];
  openSourceTopic: [];
}>();

const rows = computed(() => buildTimelineRows({
  entries: props.timeline?.entries ?? [],
  liveOverlay: props.liveOverlay,
  conversationId: props.room.conversationId,
  topicId: props.room.topicId,
}));

/** Peer notices share the capsule of the visible public reply, or of the
 *  active activity row while that reply is still being composed. Sent-only and
 *  terminal failed turns have no owner and retain the standalone card. */
const peerOwners = computed(() => peerCapsuleOwner(
  props.timeline?.entries ?? [],
  rows.value.flatMap((row) => row.kind === "activity" ? [{
    key: row.key,
    runId: row.entry.runId,
    memberTurnId: row.entry.memberTurn.id,
    state: row.entry.memberTurn.state,
    live: row.live !== undefined,
  }] : []),
));
const foldedPeerMessageIds = computed(() => new Set(peerOwners.value.keys()));
const displayedRows = computed(() => rows.value.filter((row) =>
  row.kind !== "message" || !peerFolded(row.entry)));
const peerCapsules = computed(() => {
  const capsules = new Map<string, PeerMessageHistoryEntry[]>();
  for (const entry of props.timeline?.entries ?? []) {
    if (entry.kind !== "message" || !entry.message.peerReceipt) continue;
    const owner = peerOwners.value.get(entry.message.peerReceipt.messageId);
    if (!owner) continue;
    const peers = capsules.get(owner) ?? [];
    peers.push(peerReceiptToHistoryEntry({
      conversationId: entry.message.conversationId,
      peerReceipt: entry.message.peerReceipt,
    }));
    capsules.set(owner, peers);
  }
  return capsules;
});
function peerFolded(entry: TimelineMessageEntry): boolean {
  const id = entry.message.peerReceipt?.messageId;
  return id !== undefined && foldedPeerMessageIds.value.has(id);
}

const hasMoreBefore = computed(() => timelineHasMoreBefore(props.timeline));
/**
 * The pane knows what this room holds only once the room resolved AND its first page
 * landed. Before that, "no messages yet" would be a guess, so the pane holds the
 * same skeleton the session transcript uses and opening a Bot never flashes an empty
 * page first.
 *
 * A room that resolved with zero Topics is a real answer, not a wait: `pending` goes
 * false and the empty state (with its composer intro) shows at once. `showSkeleton`
 * stops at the first row, so a page that lands with content paints it directly with
 * no placeholder in between, and a live overlay is content too.
 */
const waitingForFirstPage = computed(() =>
  props.pending === true
  || (props.loading === true && (props.timeline?.entries.length ?? 0) === 0));
const showSkeleton = computed(() => waitingForFirstPage.value && rows.value.length === 0);
const liveRevision = computed(() =>
  (props.liveOverlay ?? []).reduce((sum, live) => sum + (live.revision ?? 0), 0));

const scroller = ref<HTMLElement | null>(null);
const atBottom = ref(true);
const pendingAnchor = ref<number | null>(null);
const THRESHOLD = 64;

function onScroll(): void {
  const el = scroller.value;
  if (!el) return;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= THRESHOLD;
  persistTimelineScroll();
}

const splitLayoutStore = useSplitLayoutStore();
let lastTimelineSaveTs = 0;
function persistTimelineScroll(): void {
  if (!props.scrollPaneKey) return;
  const el = scroller.value;
  if (!el) return;
  const now = Date.now();
  if (now - lastTimelineSaveTs < 150) return;
  lastTimelineSaveTs = now;
  splitLayoutStore.saveScroll(props.scrollPaneKey, { scrollTop: el.scrollTop, atBottom: atBottom.value });
}
function restoreTimelineScroll(): void {
  if (!props.scrollPaneKey) return;
  const el = scroller.value;
  if (!el) return;
  const rec = splitLayoutStore.getScroll(props.scrollPaneKey);
  if (!rec || rec.atBottom) {
    atBottom.value = true;
    scrollToBottom(false);
    return;
  }
  el.scrollTop = rec.scrollTop;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= THRESHOLD;
}
const timelineInstanceId = computed(() => {
  const direct = useDirectBotsStore();
  const groups = useGroupsStore();
  const chat = useChatStore();
  return direct.instanceId ?? groups.instanceId ?? chat.instanceId ?? "";
});
onMounted(() => {
  if (!props.scrollPaneKey) return;
  void nextTick(() => restoreTimelineScroll());
});
watch(() => props.scrollPaneKey, () => {
  if (!props.scrollPaneKey) return;
  void nextTick(() => restoreTimelineScroll());
});
watch(() => rows.value.length, (now, prev) => {
  if (!props.scrollPaneKey) return;
  if (prev === 0 && now > 0) void nextTick(() => restoreTimelineScroll());
});

function scrollToBottom(smooth = false): void {
  const el = scroller.value;
  if (!el) return;
  if (typeof el.scrollTo === "function") {
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  } else {
    el.scrollTop = el.scrollHeight;
  }
  // content-visibility rows paint at the contained-size estimate and late layout
  // (images, fonts, code) keeps growing the content, so re-pin until the reader
  // takes over. Skipped for smooth jumps and where rAF is unavailable.
  if (smooth || typeof requestAnimationFrame !== "function") return;
  let pinnedHeight = el.scrollHeight;
  let tries = 0;
  const settle = (): void => {
    const current = scroller.value;
    if (!current) return;
    if (pinnedHeight - current.scrollTop - current.clientHeight > THRESHOLD) return;
    if (current.scrollHeight !== pinnedHeight) {
      pinnedHeight = current.scrollHeight;
      current.scrollTop = current.scrollHeight;
    }
    if (++tries < 40) requestAnimationFrame(settle);
  };
  requestAnimationFrame(settle);
}

watch(
  () => rows.value.length,
  (now, previous) => {
    if (pendingAnchor.value !== null && now > previous) {
      const anchor = pendingAnchor.value;
      pendingAnchor.value = null;
      void nextTick(() => {
        const el = scroller.value;
        if (el) el.scrollTop = el.scrollHeight - anchor;
      });
      return;
    }
    // Re-check at execution time: a pane restore (split workbench) may have
    // landed between scheduling and this callback and cleared the pin.
    void nextTick(() => {
      if (atBottom.value) scrollToBottom(false);
    });
  },
);

watch(liveRevision, () => {
  void nextTick(() => {
    if (atBottom.value) scrollToBottom(false);
  });
});

async function handleLoadOlder(): Promise<void> {
  const el = scroller.value;
  if (!el || props.loadingOlder) return;
  pendingAnchor.value = el.scrollHeight - el.scrollTop;
  try {
    if (props.loadOlder) await props.loadOlder();
    else emit("loadOlder");
  } finally {
    await nextTick();
    if (el && pendingAnchor.value !== null) {
      el.scrollTop = el.scrollHeight - pendingAnchor.value;
      pendingAnchor.value = null;
    }
  }
}

defineExpose({ scrollToBottom });
</script>

<template>
  <div class="relative flex min-h-0 flex-1 flex-col">
    <div
      v-if="forkedFrom"
      data-test="topic-fork-banner"
      class="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline bg-accent-soft px-4 py-1.5 text-xs text-fg-muted lg:px-5"
      :class="bannerInsetClass"
    >
      <GitFork :size="13" class="shrink-0 text-accent" />
      <span data-test="topic-fork-banner-title">
        {{ $t("group.topic.forkBanner", { title: forkedFrom.sourceTitle }) }}
      </span>
      <span data-test="topic-fork-banner-count">
        {{ forkedFrom.mode === "handoff"
          ? $t("group.topic.forkCarried", { count: forkedFrom.copiedMessages })
          : $t("group.topic.forkCopied", { count: forkedFrom.copiedMessages }) }}
      </span>
      <span v-if="forkedFrom.omittedMessages > 0" data-test="topic-fork-banner-omitted">
        {{ $t("group.topic.forkOmitted", { count: forkedFrom.omittedMessages }) }}
      </span>
      <button
        v-if="forkSourceAvailable"
        type="button"
        data-test="topic-fork-banner-source"
        class="font-medium text-accent-text underline-offset-2 hover:underline"
        @click="emit('openSourceTopic')"
      >
        {{ $t("group.topic.forkSource") }}
      </button>
    </div>
    <div
      ref="scroller"
      data-test="conversation-timeline-scroller"
      class="thin-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4 lg:pl-5 lg:pr-5 lg:pt-5"
      :class="topInsetClass"
      @scroll.passive="onScroll"
    >
      <div v-if="hasMoreBefore" class="mb-4 flex justify-center">
        <button
          type="button"
          data-test="timeline-load-older"
          :disabled="loadingOlder"
          class="flex items-center gap-1.5 rounded-pill border border-hairline bg-bg/60 px-3 py-1 text-xs font-medium text-fg-muted shadow-press transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50 dark:bg-white/[0.04]"
          @click="handleLoadOlder"
        >
          <Loader2 v-if="loadingOlder" :size="12" class="animate-spin motion-reduce:animate-none" />
          <span>{{ $t("chat.loadOlder") }}</span>
        </button>
      </div>

      <div
        v-if="showSkeleton"
        data-test="timeline-skeleton"
        aria-hidden="true"
        class="min-h-full"
      >
        <ConversationSkeleton />
      </div>

      <div
        v-else-if="!loading && displayedRows.length === 0"
        data-test="timeline-empty"
        class="flex min-h-full flex-col items-center justify-center gap-2 py-12 text-center"
      >
        <slot name="empty" :hint="emptyHint ?? $t('conversation.timeline.empty')">
          <MessagesSquare :size="22" class="text-fg-muted" />
          <p data-test="timeline-empty-hint" class="text-xs text-fg-muted">
            {{ emptyHint ?? $t("conversation.timeline.empty") }}
          </p>
        </slot>
      </div>

      <div v-else class="mx-auto max-w-3xl space-y-5">
        <template v-for="(row, index) in displayedRows" :key="row.key">
          <DispatchedSessionCard
            v-if="dispatchedMessageOf(row)"
            :data-row-key="row.key"
            :message="dispatchedMessageOf(row)!"
            :instance-id="timelineInstanceId"
          />
          <TimelineRow
            v-else
            :data-row-key="row.key"
            :data-first="index === 0 ? 'true' : undefined"
            :row="row"
            :room="room"
            :is-run-queued="isRunQueued"
            :keep-mobile-identity="keepMobileIdentity"
            :fork-message="forkMessage"
            :peer-messages="peerCapsules.get(row.key)"
            :peer-message-folded="row.kind === 'message' && peerFolded(row.entry)"
            @open-detail="(payload) => emit('openDetail', payload)"
          />
        </template>
      </div>

      <p v-if="error" data-test="timeline-error" class="mt-3 text-center text-xs text-danger-text">
        {{ error }}
      </p>
    </div>

    <TranscriptJumpLatest :visible="!atBottom" @jump="scrollToBottom()" />
  </div>
</template>
