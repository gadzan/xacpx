<script setup lang="ts">
import { computed, inject } from "vue";
import type { Thread, ThreadEvent, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import TranscriptRow from "../components/TranscriptRow.vue";
import StreamMarkdown from "../components/StreamMarkdown.vue";
import BotAvatar from "../components/BotAvatar.vue";
import type { AvatarMember } from "../components/GroupAvatarStack.vue";
import { avatarForThread } from "../lib/bot-avatar-state";
import { adapterFor } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import PluginSlot from "./PluginSlot.vue";
import type { ThreadCommandNotice } from "./types";
import type { ThreadScope } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";

const props = defineProps<{
  events: ThreadEvent[];
  notices?: ThreadCommandNotice[];
  scope?: ThreadScope;
  thread?: Thread;
  kind: ThreadKind;
  members?: AvatarMember[];
  driver?: string | null;
  loading?: boolean;
  loadingOlder?: boolean;
  hasMore?: boolean;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{ loadOlder: [] }>();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const adapter = computed(() => pluginHost?.adapterFor(props.kind) ?? adapterFor(props.kind));
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));
const threadAvatar = computed(() => props.thread ? avatarForThread(props.thread, props.events) : undefined);

function memberForEvent(event: ThreadEvent): AvatarMember | undefined {
  const memberId = event.memberId ?? payload(event).memberId;
  return typeof memberId === "string" ? props.members?.find((member) => member.id === memberId) : undefined;
}

function avatarForEvent(event: ThreadEvent) {
  return memberForEvent(event)?.avatar ?? threadAvatar.value;
}

function driverForEvent(event: ThreadEvent): string | null | undefined {
  return memberForEvent(event)?.driver ?? props.driver;
}

function nameForEvent(event: ThreadEvent): string | undefined {
  return memberForEvent(event)?.name ?? messageSpeaker(event);
}

function payload(event: ThreadEvent): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};
}

function messageText(event: ThreadEvent): string {
  const value = payload(event).text;
  return typeof value === "string" ? value : "";
}

function messageSpeaker(event: ThreadEvent): string | undefined {
  const value = payload(event).speaker ?? payload(event).author;
  return typeof value === "string" && value ? value : undefined;
}

function messageOwn(event: ThreadEvent): boolean {
  return payload(event).role === "user" || payload(event).own === true;
}

function eventSummary(event: ThreadEvent): string {
  const value = payload(event);
  const label = value.title ?? value.summary ?? value.label;
  return typeof label === "string" && label ? label : event.kind;
}

function eventSource(event: ThreadEvent): string {
  const value = payload(event);
  const source = value.agent ?? value.source ?? value.from;
  return typeof source === "string" ? source : "thread";
}

function detail(event: ThreadEvent): string {
  try {
    return JSON.stringify(event.payload, null, 2);
  } catch {
    return String(event.payload);
  }
}

function streaming(event: ThreadEvent, index: number): boolean {
  return index === props.events.length - 1
    && event.kind === "message"
    && payload(event).streaming === true;
}
</script>

<template>
  <section class="thread-timeline" data-test="thread-timeline" aria-live="polite">
    <PluginSlot name="timeline.before" :context="{ scope, thread, threadId: events[0]?.threadId }" />
    <button
      v-if="hasMore || loadingOlder"
      type="button"
      class="thread-timeline-older"
      data-test="thread-timeline-older"
      :disabled="loadingOlder"
      @click="emit('loadOlder')"
    >{{ loadingOlder ? t('loading') : t('loadEarlier') }}</button>

    <div v-if="loading && events.length === 0" class="thread-timeline-empty" data-test="thread-timeline-loading">
      {{ t('loading') }}
    </div>
    <div v-else-if="events.length === 0 && !notices?.length" class="thread-timeline-empty" data-test="thread-timeline-empty">
      {{ t('noMessages') }}
    </div>

    <ol v-else class="thread-timeline-list">
      <li v-for="(event, index) in events" :key="event.id" :data-event-id="event.id" :data-event-seq="event.seq">
        <PluginSlot :name="event.kind" message :context="{ scope, thread, event }">
          <template v-if="event.kind === 'message'">
            <TranscriptRow
              :row-id="event.id"
              :driver="driver ?? undefined"
              :speaker="messageOwn(event) ? undefined : messageSpeaker(event)"
              :own="messageOwn(event)"
              :hide-identity-on-mobile="adapter.kind === 'session' || adapter.kind === 'direct'"
            >
              <template #avatar>
                <BotAvatar :avatar="avatarForEvent(event)" :driver="driverForEvent(event)" :name="nameForEvent(event)" :size="28" static />
              </template>
              <StreamMarkdown :text="messageText(event)" :streaming="streaming(event, index)" />
            </TranscriptRow>
          </template>
          <details v-else class="thread-event" data-test="thread-event">
            <summary class="thread-event-summary">
              <span class="thread-event-kind">{{ event.kind }}</span>
              <span class="thread-event-title">{{ eventSummary(event) }}</span>
              <span class="thread-event-source">{{ eventSource(event) }}</span>
              <span class="thread-event-seq">#{{ event.seq }}</span>
            </summary>
            <pre class="thread-event-payload">{{ detail(event) }}</pre>
          </details>
        </PluginSlot>
        <PluginSlot name="timeline.message-actions" :context="{ scope, thread, event }" />
      </li>
    </ol>

    <ul v-if="notices?.length" class="thread-command-notices" data-test="thread-command-replies">
      <li v-for="notice in notices" :key="notice.id" class="thread-command-notice" data-test="thread-command-reply">
        <span class="thread-command-notice-label">{{ t('commandResult') }}</span>
        <StreamMarkdown :text="notice.text" />
      </li>
    </ul>
    <PluginSlot name="timeline.after" :context="{ scope, thread, threadId: events[0]?.threadId }" />
  </section>
</template>

<style scoped>
.thread-timeline {
  min-height: 0;
  overflow-y: auto;
  padding: 0.75rem;
  display: grid;
  align-content: start;
  gap: 0.75rem;
}
.thread-timeline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.75rem;
}
.thread-timeline-older {
  justify-self: center;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.25rem 0.75rem;
  font: inherit;
  cursor: pointer;
}
.thread-timeline-empty {
  color: var(--fg-muted);
  text-align: center;
  padding: 2rem 1rem;
}
.thread-command-notices {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.5rem;
}
.thread-command-notice {
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  padding: 0.5rem 0.75rem;
  font-size: 0.8125rem;
}
.thread-command-notice-label {
  display: block;
  margin-bottom: 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-event {
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  padding: 0.5rem 0.75rem;
}
.thread-event-summary {
  display: flex;
  gap: 0.5rem;
  align-items: baseline;
  cursor: pointer;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.thread-event-kind {
  color: var(--accent);
  font-weight: 600;
}
.thread-event-title {
  color: var(--fg);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-event-source {
  margin-left: auto;
}
.thread-event-payload {
  margin: 0.5rem 0 0;
  max-height: 16rem;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.75rem;
}
</style>
