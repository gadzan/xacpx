<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { AlertCircle, Bot, Check, Copy } from "lucide-vue-next";
import { useI18n } from "vue-i18n";
import AgentIcon from "./AgentIcon.vue";

/**
 * One conversation row, shared by every pane (session, Direct Bot, Group).
 *
 * `own` renders the reader's own message: right-aligned, no avatar, no speaker
 * label.
 */
const props = defineProps<{
  driver?: string | null;
  /** Who is speaking. Absent for the reader's own messages. */
  speaker?: string;
  /** Role / description shown after the name. */
  speakerRole?: string;
  /** Make the speaker name a button that opens the Run drawer. */
  speakerClickable?: boolean;
  own?: boolean;
  hideLeadingAvatar?: boolean;
  /** Mobile (<lg) transcripts drop per-row identity: the avatar + speaker ride the
   *  pane's pinned top bar instead of fronting every bubble (see the chat reference
   *  design). Group transcripts keep per-row identity — many Bots speak there. */
  hideIdentityOnMobile?: boolean;
  /** Stable id for the prepend scroll anchor. */
  rowId?: string;
  enterClass?: string;
  enterStyle?: Record<string, string>;
  /** Optional BCP-47/UI locale override for the row's own feedback copy. */
  locale?: string;
  /** Exact text to copy. When omitted, the visible message content is read at
   *  click time, so the host can keep owning its row model. */
  copyText?: string;
}>();

const emit = defineEmits<{ speakerClick: [] }>();

const { locale: i18nLocale } = useI18n();
const resolvedLocale = computed(() => props.locale ?? String(i18nLocale.value ?? "en"));
const zh = computed(() => resolvedLocale.value.toLowerCase().startsWith("zh"));
const copyLabels = computed(() => zh.value
  ? { copy: "复制", copied: "已复制", failed: "复制失败" }
  : { copy: "Copy", copied: "Copied", failed: "Copy failed" });

/** The row already uses the driver glyph as the avatar; this keeps the spoken
 *  identity legible when a group member has no explicit role string. Never
 *  repeat the speaker name back as its role. */
const DRIVER_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  "claude-code": "Claude Code",
  gemini: "Gemini",
  cursor: "Cursor",
  opencode: "OpenCode",
};
const roleText = computed(() => {
  const role = props.speakerRole?.trim();
  if (role) return role;
  const driver = props.driver?.trim();
  const speaker = props.speaker?.trim();
  if (!driver || !speaker) return "";
  const label = DRIVER_LABELS[driver.toLowerCase()] ?? driver;
  return label.toLowerCase() === speaker.toLowerCase() ? "" : label;
});

const rootEl = ref<HTMLElement | null>(null);
const copyState = ref<"copied" | "failed" | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let copyToken = 0;

function clearCopyTimer(): void {
  if (copyTimer !== null) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
}

function showCopyState(state: "copied" | "failed"): void {
  copyState.value = state;
  clearCopyTimer();
  copyTimer = setTimeout(() => {
    copyState.value = null;
    copyTimer = null;
  }, 1800);
}

function readNodeText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof HTMLElement)) return "";
  if (node.tagName === "BR") return "\n";
  // An image-only reply still carries meaning: keep its alt text, and its source when
  // it is a real link rather than an inline data blob.
  if (node.tagName === "IMG") {
    const alt = node.getAttribute("alt")?.trim() ?? "";
    const src = node.getAttribute("src") ?? "";
    if (src && !src.startsWith("data:")) return alt ? `![${alt}](${src})` : `![](${src})`;
    return alt;
  }
  // A rendered table has no textual separators, so cells would otherwise collide into
  // one run of characters. Tab-separated cells, one line per row, paste back as a table.
  if (node.tagName === "TABLE") {
    const rows = [...node.querySelectorAll("tr")]
      .map((row) => [...row.children].map((cell) => readNodeText(cell).replace(/\s+/g, " ").trim()).join("\t"))
      .filter((row) => row.length > 0);
    return `\n${rows.join("\n")}\n`;
  }
  // List items lose their markers in textContent: three steps would paste as three
  // unattributed lines. Numbered lists keep their numbers, plain lists keep a dash.
  if (node.tagName === "OL" || node.tagName === "UL") {
    const items = [...node.children].filter((child) => child.tagName === "LI");
    if (items.length) {
      const start = Number(node.getAttribute("start") ?? "1");
      const first = Number.isFinite(start) ? start : 1;
      const bullets = items
        .map((item, index) => `${node.tagName === "OL" ? `${first + index}.` : "-"} ${readNodeText(item).replace(/\s+/g, " ").trim()}`)
        .join("\n");
      return `\n${bullets}\n`;
    }
  }
  const children = [...node.childNodes].map(readNodeText).join("");
  // Block boundaries carry the reading order into plain text. Code keeps its
  // own newlines inside <pre>; this only supplies the missing paragraph/list
  // breaks that textContent would otherwise glue together.
  const block = /^(P|DIV|LI|PRE|BLOCKQUOTE|TR|H[1-6]|HR)$/.test(node.tagName);
  return block ? `\n${children}\n` : children;
}

function cleanCopyNode(node: HTMLElement): string {
  const clone = node.cloneNode(true) as HTMLElement;
  // Buttons and code headers are affordances, not message content. Removing
  // them keeps "Copy"/language labels out of the clipboard payload.
  clone.querySelectorAll("button, .md-code-head, .mmd-controls, .md-code-copy").forEach((element) => element.remove());
  return readNodeText(clone)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The host already computes the exact row payload, but ThreadTimeline owns that
 *  model. This reader keeps the pristine copy path when it is not supplied and
 *  copies only prose/message bodies — never reasoning labels, tool chrome, or
 *  metadata. */
function messageCopySource(): string {
  const explicit = props.copyText?.trim();
  if (explicit) return explicit;
  const bubble = rootEl.value?.querySelector<HTMLElement>(".cv-bubble");
  if (!bubble) return "";
  const nodes = [...bubble.querySelectorAll<HTMLElement>(".stream-md, .agent-message-body")].filter((node) => {
    if (node.classList.contains("agent-message-body")
      || node.classList.contains("turn-markdown")
      || node.classList.contains("timeline-agent-message")
      || node.closest('[data-test="timeline-user-bubble"]')) return true;
    // A plain assistant reply is a direct StreamMarkdown child; a tool/output
    // markdown lives inside .turn-parts and is deliberately excluded.
    return node.parentElement === bubble;
  });
  return nodes.map(cleanCopyNode).filter(Boolean).join("\n\n");
}

async function writeClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission-gated or insecure contexts fall through to the selection
      // fallback, matching the rest of the workbench.
    }
  }
  if (typeof document.execCommand !== "function") return false;
  const area = document.createElement("textarea");
  const active = document.activeElement as HTMLElement | null;
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    area.remove();
    active?.focus?.();
  }
  return copied;
}

async function copyMessage(text: string): Promise<void> {
  // Nothing copyable in this row (tool chrome only): staying silent is honest, where a
  // "Copy failed" would blame the clipboard for content that was never there.
  if (!text) return;
  const token = ++copyToken;
  const copied = await writeClipboard(text);
  if (token !== copyToken) return;
  showCopyState(copied ? "copied" : "failed");
}

/** ThreadTimeline renders the copy action in the meta slot but cannot hand this
 *  row its local clipboard fallback. Take over that one click without changing
 *  the parent: the control, its data-test and the row content all stay intact. */
function onRootClickCapture(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>('[data-test="timeline-copy"]');
  if (!button || button.disabled) return;
  event.stopPropagation();
  void copyMessage(messageCopySource());
}

onBeforeUnmount(() => {
  copyToken += 1;
  clearCopyTimer();
});
</script>

<template>
  <div
    ref="rootEl"
    class="conversation-row group flex w-full flex-col"
    :class="[own ? 'items-end' : '', enterClass]"
    :style="enterStyle"
    :data-row-id="rowId"
    :data-copy-state="copyState ?? undefined"
    tabindex="-1"
    @click.capture="onRootClickCapture"
  >
    <div class="flex w-full gap-3" :class="own ? 'justify-end' : ''">
      <div v-if="!own && !hideLeadingAvatar" class="agent-avatar mt-0.5 h-8 w-8 shrink-0 self-start" :class="hideIdentityOnMobile ? 'hidden lg:block' : ''" data-avatar-key="row">
        <!-- A slotted BotAvatar draws its own silhouette: no round backing (it reads as a
             halo in the dark theme) and no clipping, so its status badge stays whole. The
             driver-icon fallback keeps the round surface backing. -->
        <span class="grid h-8 w-8 place-items-center" :class="$slots.avatar ? '' : 'overflow-hidden rounded-full bg-surface'">
          <slot name="avatar">
            <AgentIcon v-if="driver" :driver="driver" :size="20" fill />
            <Bot v-else :size="20" class="text-fg-muted" />
          </slot>
        </span>
      </div>

      <div
        class="cv-bubble min-w-0"
        :class="own ? 'flex max-w-[80%] flex-col items-end' : 'flex-1 space-y-2.5'"
      >
        <div v-if="!own && speaker" class="transcript-speaker flex items-center" :class="hideIdentityOnMobile ? 'hidden lg:flex' : ''">
          <!-- Touch keeps the 44px box, but the text starts at the bubble edge:
               centered text floats ~10px right and reads as avatar/name gap. -->
          <button
            v-if="speakerClickable"
            type="button"
            data-test="transcript-speaker"
            class="transcript-speaker-name max-w-full truncate text-xs font-semibold text-fg transition-colors hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:items-center"
            :title="speaker"
            @click.stop="emit('speakerClick')"
          >{{ speaker }}</button>
          <span v-else class="transcript-speaker-name max-w-full truncate text-xs font-semibold text-fg" :title="speaker">{{ speaker }}</span>
          <span v-if="roleText" data-test="transcript-speaker-role" class="transcript-speaker-role text-xs font-normal text-fg-muted" :title="roleText">{{ roleText }}</span>
        </div>

        <slot />
      </div>
    </div>

    <!-- Opt-in meta row under the bubble. It deliberately lives OUTSIDE the
         max-w-[80%] / content-visibility column: on iOS Safari that column keeps
         its bubble width and paint-clips a wider time+copy row, cutting the
         timestamp. Out here the meta's containing block is the full-width row, so
         fit-content can never spill past it in any engine. Non-own rows indent
         by the avatar column (ml-11) so the time starts at the bubble's edge;
         the lg: variant mirrors the avatar, which only takes space on desktop. -->
    <div v-if="$slots.meta || copyState" class="conversation-meta flex" :class="own ? 'justify-end' : (hideLeadingAvatar ? '' : (hideIdentityOnMobile ? 'lg:ml-11' : 'ml-11'))">
      <slot name="meta" />
      <button
        v-if="own"
        type="button"
        data-test="transcript-copy"
        class="transcript-own-copy"
        :title="copyLabels.copy"
        :aria-label="copyLabels.copy"
        @click.stop="copyMessage(messageCopySource())"
      >
        <Check v-if="copyState === 'copied'" :size="14" aria-hidden="true" />
        <Copy v-else :size="14" aria-hidden="true" />
      </button>
      <Transition name="copy-feedback">
        <span
          v-if="copyState"
          data-test="transcript-copy-feedback"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          class="transcript-copy-feedback"
          :class="{ 'is-error': copyState === 'failed' }"
        >
          <Check v-if="copyState === 'copied'" :size="12" aria-hidden="true" />
          <AlertCircle v-else :size="12" aria-hidden="true" />
          {{ copyState === "copied" ? copyLabels.copied : copyLabels.failed }}
        </span>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.conversation-row {
  min-width: 0;
  max-width: 100%;
  row-gap: 0.125rem;
}

/* The browser skips layout and paint for off-screen rows, so a long history stays
   smooth no matter how heavy each row is (markdown, tool cards, diffs). Rows stay
   in the DOM, so streaming, expand/collapse, find-in-page and the prepend
   scroll-anchor keep working. */
.cv-bubble {
  content-visibility: auto;
  contain-intrinsic-size: auto 88px;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}

.cv-bubble :deep(.stream-md:not(.tool-detail-markdown)) {
  min-width: 0;
  max-width: 100%;
  font-size: 0.9375rem;
  line-height: 1.62;
}

.cv-bubble :deep(.timeline-user-bubble) {
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
  border-color: color-mix(in srgb, var(--accent) 18%, transparent);
  box-shadow: 0 1px 2px rgb(var(--c-accent) / 0.05);
}

.cv-bubble :deep(pre) {
  max-width: 100%;
}

.transcript-speaker {
  min-width: 0;
  max-width: 100%;
  gap: 0.5rem;
}

.transcript-speaker-name {
  min-width: 0;
}

.transcript-speaker-role {
  min-width: 0;
  max-width: 11rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-meta {
  min-width: 0;
  max-width: 100%;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.transcript-copy-feedback {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  border-radius: var(--r-pill);
  background: color-mix(in srgb, var(--success) 11%, transparent);
  padding: 0.125rem 0.4375rem;
  color: var(--success);
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
}

.transcript-copy-feedback.is-error {
  background: color-mix(in srgb, var(--danger) 11%, transparent);
  color: var(--danger);
}

.conversation-row[data-copy-state="copied"] :deep([data-test="timeline-copy"]),
.conversation-row[data-copy-state="copied"] .transcript-own-copy {
  color: var(--success);
  background: color-mix(in srgb, var(--success) 10%, transparent);
}

.conversation-row[data-copy-state="failed"] :deep([data-test="timeline-copy"]),
.conversation-row[data-copy-state="failed"] .transcript-own-copy {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}

.transcript-own-copy {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  place-items: center;
  border: 0;
  border-radius: var(--r-item);
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease);
}

.conversation-row:hover .transcript-own-copy,
.conversation-row:focus-within .transcript-own-copy,
.conversation-row[data-copy-state] .transcript-own-copy {
  opacity: 1;
}

.transcript-own-copy:hover,
.transcript-own-copy:focus-visible {
  background: var(--fill-hover);
  color: var(--fg);
}

@media (pointer: coarse), (max-width: 1023px) {
  .transcript-own-copy {
    width: 2.75rem;
    height: 2.75rem;
    opacity: 1;
  }
}

.copy-feedback-enter-active,
.copy-feedback-leave-active {
  transition: opacity var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.copy-feedback-enter-from,
.copy-feedback-leave-to {
  opacity: 0;
  transform: translateY(0.125rem);
}

/* The avatar hangs at the scroller top until the next assistant row pushes it
   away. `self-start` keeps it from stretching to full row height, which would
   leave sticky no room to travel. */
.agent-avatar {
  position: sticky;
  top: 0;
  z-index: 5;
}

@media (pointer: coarse) {
  .transcript-copy-feedback {
    min-height: 1.75rem;
    padding-inline: 0.5rem;
    font-size: 0.6875rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .transcript-own-copy {
    transition: none;
  }
  .copy-feedback-enter-active,
  .copy-feedback-leave-active {
    transition: none;
  }
}
</style>
