<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Command, Search } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type WorkbenchCommandEntry } from "../thread/plugin-ui";
import PluginSlot from "../thread/PluginSlot.vue";
import { avatarForThread, threadAvatarMembers, threadSettings, type ThreadMemberAvatar } from "../lib/bot-avatar-state";
import { botDisabled } from "../lib/bot-group-api";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import GroupAvatarStack from "./GroupAvatarStack.vue";

interface BuiltinCommand {
  id: string;
  label: string;
  description?: string;
  shortcut?: string;
  keywords?: string[];
  /** True when this command opens a new surface that should own the focus
   *  after the palette closes (see `yieldFocusOnUnmount` below). */
  yieldFocus?: boolean;
  run: () => void;
}

const props = defineProps<{ store: ThreadEngine; locale?: string; commands?: BuiltinCommand[] }>();
const emit = defineEmits<{ close: []; "select-scope": [scope: ThreadScope] }>();

const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const query = ref("");
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
const loading = ref(false);
let previouslyFocused: HTMLElement | null = null;
/** A builtin that opens a surface (`yieldFocus`) owns the focus after
 *  choose(): the unmount restore below must not bounce it back to the
 *  opener. In-place toggles leave it unset so focus returns to the opener. */
let yieldFocusOnUnmount = false;
let loadEpoch = 0;

type SectionId = "teammates" | "sessions" | "commands";
type RowIcon = "bot" | "group" | "session" | "command";

interface Row {
  key: string;
  title: string;
  kind: string;
  typeLabel: string;
  section: SectionId;
  icon: RowIcon;
  instanceName: string;
  subtitle?: string;
  persona?: string;
  disabled?: boolean;
  shortcut?: string;
  scope?: ThreadScope;
  command?: WorkbenchCommandEntry;
  builtin?: BuiltinCommand;
  avatar?: BotAvatarConfig;
  members: ThreadMemberAvatar[];
  driver?: string | null;
}

const SECTION_ORDER: SectionId[] = ["teammates", "sessions", "commands"];

function textSetting(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value.trim() : "";
}

function memberSummary(members: readonly ThreadMemberAvatar[]): string {
  const names = members.map((member) => member.name).filter((name): name is string => Boolean(name));
  if (!names.length) return "";
  return `${names.slice(0, 3).join(" · ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`;
}

const zh = computed(() => (props.locale ?? "").toLowerCase().startsWith("zh"));

function typeLabel(kind: string): string {
  if (kind === "direct") return zh.value ? "伙伴" : "Bot";
  if (kind === "group") return zh.value ? "群聊" : "Group";
  if (kind === "topic") return zh.value ? "话题" : "Topic";
  return zh.value ? "会话" : "Session";
}

function sectionLabel(section: SectionId): string {
  if (section === "teammates") return zh.value ? "伙伴与群聊" : "Bots & Groups";
  if (section === "sessions") return zh.value ? "会话" : "Sessions";
  return zh.value ? "命令" : "Commands";
}

function threadRow(instanceId: string, thread: Thread): Row {
  const scope = { instanceId, threadId: thread.id };
  const pane = props.store.pane(scope);
  const loaded = pane?.thread?.id === thread.id;
  const events = loaded ? pane.events : [];
  const settings = threadSettings(thread, events);
  const direct = thread.kind === "direct";
  const group = thread.kind === "group" || thread.kind === "topic";
  const persona = direct ? textSetting(settings, "persona") : "";
  const description = group ? textSetting(settings, "description") : "";
  const members = group ? threadAvatarMembers(thread, loaded ? pane.members : [], events) : [];
  const subtitle = direct ? persona : group ? memberSummary(members) || description : undefined;
  return {
    key: scopeKey(scope),
    scope,
    title: thread.title || thread.id,
    kind: thread.kind,
    typeLabel: typeLabel(thread.kind),
    section: direct || group ? "teammates" : "sessions",
    icon: direct ? "bot" : group ? "group" : "session",
    instanceName: props.store.instanceNameFor(instanceId),
    subtitle,
    persona: persona || undefined,
    disabled: direct ? botDisabled(thread, events) : undefined,
    avatar: direct ? avatarForThread(thread, events) : undefined,
    members,
    driver: thread.executionDriver,
  };
}

function commandRow(command: WorkbenchCommandEntry): Row {
  return {
    key: `plugin:${command.pluginId}:${command.id}`,
    title: command.label,
    kind: command.category ?? "command",
    typeLabel: command.category ?? (zh.value ? "命令" : "Command"),
    section: "commands",
    icon: "command",
    instanceName: command.pluginId,
    subtitle: command.description,
    shortcut: command.shortcut,
    command,
    members: [],
  };
}

function builtinRow(command: BuiltinCommand): Row {
  return {
    key: `builtin:${command.id}`,
    title: command.label,
    kind: "shortcuts",
    typeLabel: zh.value ? "帮助" : "Help",
    section: "commands",
    icon: "command",
    instanceName: zh.value ? "工作台" : "Workbench",
    subtitle: command.description,
    shortcut: command.shortcut,
    builtin: command,
    members: [],
  };
}

function matches(row: Row, terms: string[]): boolean {
  if (!terms.length) return true;
  const haystack = [
    row.title,
    row.kind,
    row.typeLabel,
    row.instanceName,
    row.subtitle ?? "",
    row.persona ?? "",
    row.shortcut ?? "",
    row.scope?.threadId ?? "",
    ...row.members.map((member) => member.name ?? ""),
    ...(row.command?.keywords ?? []),
    ...(row.builtin?.keywords ?? []),
  ].join(" ").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

const allRows = computed<Row[]>(() => {
  const threadRows: Row[] = props.store.data.remoteInstances.flatMap((instance) =>
    props.store.threadsFor(instance.instanceId).map((thread) => threadRow(instance.instanceId, thread)),
  );
  const builtinRows: Row[] = (props.commands ?? []).map(builtinRow);
  const commandRows: Row[] = (host?.visibleCommands(host.getState()) ?? []).map(commandRow);
  return [...threadRows, ...builtinRows, ...commandRows];
});

const filteredRows = computed<Row[]>(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return allRows.value
    .filter((row) => matches(row, terms))
    .sort((left, right) => SECTION_ORDER.indexOf(left.section) - SECTION_ORDER.indexOf(right.section));
});

interface Section {
  id: SectionId;
  label: string;
  rows: Array<{ row: Row; index: number }>;
}

const sections = computed<Section[]>(() => {
  const buckets = new Map<SectionId, Section>();
  for (const id of SECTION_ORDER) buckets.set(id, { id, label: sectionLabel(id), rows: [] });
  let index = 0;
  for (const row of filteredRows.value) {
    buckets.get(row.section)!.rows.push({ row, index });
    index += 1;
  }
  return SECTION_ORDER.map((id) => buckets.get(id)!).filter((section) => section.rows.length > 0);
});

const rows = computed<Row[]>(() => sections.value.flatMap((section) => section.rows.map((entry) => entry.row)));

function clampActive(): void {
  if (active.value >= rows.value.length) active.value = Math.max(0, rows.value.length - 1);
}

function scrollActive(): void {
  void nextTick(() => {
    list.value?.querySelector<HTMLElement>(".palette-row.active")?.scrollIntoView?.({ block: "nearest" });
  });
}

function close(): void {
  emit("close");
}

function openScope(scope: ThreadScope): void {
  emit("select-scope", scope);
  emit("close");
}

function choose(row: Row): void {
  if (row.builtin) {
    if (row.builtin.yieldFocus) yieldFocusOnUnmount = true;
    row.builtin.run();
  }
  else if (row.command && host) void host.runCommand(row.command, { state: host.getState() });
  else if (row.scope) emit("select-scope", row.scope);
  emit("close");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (event.isComposing) return;
    event.preventDefault();
    close();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    if (rows.value.length) active.value = Math.min(active.value + 1, rows.value.length - 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    active.value = Math.max(active.value - 1, 0);
  } else if (event.key === "Enter") {
    if (event.isComposing) return;
    event.preventDefault();
    const row = rows.value[active.value];
    if (row) choose(row);
  }
}

async function refresh(): Promise<void> {
  const current = ++loadEpoch;
  loading.value = true;
  try {
    await props.store.loadRemoteInstances(true);
  } catch {
    // Keep whatever instances are already cached; the search still works.
  }
  const instances = [...props.store.data.remoteInstances];
  await Promise.allSettled(instances.map((instance) =>
    props.store.loadThreads({ instanceId: instance.instanceId, limit: 200 }),
  ));
  if (current === loadEpoch) loading.value = false;
}

const paletteContext = computed(() => ({
  store: props.store,
  query: query.value,
  rows: rows.value,
  loading: loading.value,
  active: active.value,
  close,
  openScope,
  refresh,
  run: choose,
}));
const paletteContextKey = computed(() => [
  query.value,
  loading.value,
  active.value,
  rows.value.map((row) => row.key).join(","),
].join("|"));

watch(rows, () => {
  clampActive();
  scrollActive();
}, { flush: "post" });
watch(active, scrollActive, { flush: "post" });
onMounted(() => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Focus must never wait for any instance: a slow or hung thread list would
  // otherwise leave the user's keystrokes in the composer behind the panel.
  void nextTick(() => input.value?.focus());
  void refresh();
});
onBeforeUnmount(() => {
  loadEpoch += 1;
  if (!yieldFocusOnUnmount) previouslyFocused?.focus();
});
// The shell closes the palette synchronously (e.g. Ctrl+Shift+O opening a
// dialog over it), so the yield must land before unmount — a prop change
// would arrive too late. Synchronous by design.
defineExpose({
  yieldFocus: () => { yieldFocusOnUnmount = true; },
});
</script>

<template>
  <PluginSlot name="command-palette" replace :context="paletteContext" :context-key="paletteContextKey">
    <div class="palette-scrim" data-test="command-palette" role="dialog" aria-modal="true" :aria-label="zh ? '快速跳转' : 'Quick jump'" @click.self="close">
      <div class="palette-panel" @keydown="onKeydown">
        <div class="palette-search">
          <Search :size="16" aria-hidden="true" />
          <input
            ref="input"
            v-model="query"
            data-test="command-palette-input"
            data-ring="container"
            :placeholder="zh ? '搜索伙伴、会话与命令…' : 'Search bots, chats and commands…'"
            @input="active = 0; clampActive()"
          />
          <kbd>Esc</kbd>
        </div>
        <ul ref="list" class="palette-list">
          <template v-for="section in sections" :key="section.id">
            <li class="palette-section" data-test="command-palette-section" :data-section="section.id" role="presentation">{{ section.label }}</li>
            <li v-for="entry in section.rows" :key="entry.row.key">
              <button
                type="button"
                class="palette-row"
                :class="{ active: entry.index === active }"
                data-test="command-palette-row"
                :data-section="entry.row.section"
                :data-plugin-command="entry.row.command ? `${entry.row.command.pluginId}:${entry.row.command.id}` : undefined"
                :data-builtin-command="entry.row.builtin?.id"
                @mouseenter="active = entry.index"
                @click="choose(entry.row)"
              >
                <span class="palette-icon" data-test="command-palette-icon" :data-icon="entry.row.icon">
                  <BotAvatar
                    v-if="entry.row.icon === 'bot'"
                    :avatar="entry.row.avatar"
                    :driver="entry.row.driver"
                    :name="entry.row.title"
                    :size="28"
                    static
                  />
                  <GroupAvatarStack
                    v-else-if="entry.row.icon === 'group'"
                    :bots="entry.row.members"
                    :size="28"
                    :name="entry.row.title"
                    :total-count="entry.row.members.length"
                    :disabled-count="entry.row.members.filter((member) => member.enabled === false).length"
                    decorative
                  />
                  <AgentIcon v-else-if="entry.row.icon === 'session'" :driver="entry.row.driver" :title="entry.row.title" :size="24" />
                  <Command v-else :size="16" aria-hidden="true" />
                </span>
                <span class="palette-main">
                  <span class="palette-title-line">
                    <span class="palette-title">{{ entry.row.title }}</span>
                    <span v-if="entry.row.disabled" class="palette-status" data-test="command-palette-disabled">{{ zh ? '已停用' : 'Disabled' }}</span>
                  </span>
                  <span v-if="entry.row.subtitle" class="palette-subtitle" data-test="command-palette-subtitle" :title="entry.row.subtitle">{{ entry.row.subtitle }}</span>
                </span>
                <span class="palette-kind">{{ entry.row.typeLabel }}</span>
                <span class="palette-instance" :title="entry.row.instanceName">{{ entry.row.instanceName }}</span>
                <kbd v-if="entry.row.shortcut" class="palette-shortcut">{{ entry.row.shortcut }}</kbd>
              </button>
            </li>
          </template>
          <li v-if="loading" class="palette-empty">{{ zh ? '正在加载…' : 'Loading…' }}</li>
          <li v-else-if="!rows.length" class="palette-empty">{{ zh ? '没有匹配的伙伴、会话或命令' : 'No matching bots, conversations or commands' }}</li>
        </ul>
      </div>
    </div>
  </PluginSlot>
</template>

<style scoped>
.palette-scrim {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: min(12vh, 6rem) 1rem 1rem;
  background: color-mix(in srgb, var(--bg) 62%, transparent);
  backdrop-filter: blur(6px);
  animation: palette-scrim-fade var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.palette-panel {
  width: min(100%, 42rem);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 24px 80px rgb(0 0 0 / 28%);
  animation: palette-panel-pop var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.palette-search {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-height: 3rem;
  padding: 0 0.875rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
}
.palette-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
}
.palette-search input::placeholder { color: var(--fg-muted); }
.palette-search kbd {
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.palette-list { max-height: min(26rem, 62vh); margin: 0; padding: 0.375rem; overflow-y: auto; list-style: none; }
.palette-section {
  position: sticky;
  top: -0.375rem;
  z-index: 1;
  margin: 0;
  padding: 0.5rem 0.625rem 0.25rem;
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.palette-section:not(:first-child) { padding-top: 0.75rem; }
.palette-row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  min-height: 3rem;
  padding: 0.375rem 0.625rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  text-align: left;
  cursor: pointer;
}
.palette-row:hover, .palette-row.active { background: color-mix(in srgb, var(--accent) 11%, transparent); color: var(--fg); }
.palette-icon { display: grid; width: 1.75rem; height: 1.75rem; flex: none; place-items: center; }
.palette-main { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 0.125rem; }
.palette-title-line { display: flex; min-width: 0; align-items: center; gap: 0.375rem; }
.palette-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.palette-status {
  flex: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 7%, transparent);
  padding: 0.0625rem 0.375rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 500;
  line-height: 1.3;
}
.palette-subtitle { overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
.palette-kind {
  flex: none;
  max-width: 7rem;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.0625rem 0.4375rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.palette-instance { max-width: 8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); font-size: 0.6875rem; }
.palette-shortcut { flex: 0 0 auto; padding: 0.125rem 0.375rem; border: 1px solid var(--border); border-radius: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.palette-row:active { transform: scale(0.99); }
.palette-empty { padding: 1.5rem 0.75rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
@keyframes palette-scrim-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes palette-panel-pop { from { transform: scale(0.96) translateY(-4px); opacity: 0; } to { transform: scale(1) translateY(0); opacity: 1; } }
@media (max-width: 640px) {
  .palette-scrim { padding: 0.75rem; }
  .palette-instance { display: none; }
  .palette-search kbd { display: none; }
  .palette-search input { font-size: 0.875rem; }
  .palette-list { max-height: min(30rem, 68vh); }
}
@media (prefers-reduced-motion: reduce) {
  .palette-scrim, .palette-panel { animation: none; }
  .palette-row:active { transform: none; }
}
</style>
