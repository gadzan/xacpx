<script setup lang="ts">
import { computed, defineComponent, nextTick, ref, watch } from "vue";
import { Keyboard, Search, X } from "lucide-vue-next";
import { resolveThreadLocale } from "../thread/text";
import { useModalA11y } from "../lib/use-modal-a11y";

interface ShortcutRow {
  id: string;
  label: string;
  /** Each entry is one chord: `["⌘", "K"]` renders two keycaps plus a `+`. */
  combos: string[][];
  /** Extra search terms (both languages) beyond the visible label. */
  keywords?: string;
}

interface ShortcutColumn {
  id: string;
  title?: string;
  rows: ShortcutRow[];
}

interface ShortcutGroup {
  id: string;
  title: string;
  columns: ShortcutColumn[];
}

const props = withDefaults(defineProps<{
  open?: boolean;
  locale?: string;
  /** Test seam; the real panel detects the host platform itself. */
  platform?: "mac" | "other";
}>(), { open: true });

const emit = defineEmits<{ close: [] }>();

const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
const isApple = computed(() => {
  if (props.platform) return props.platform === "mac";
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);
});
const modifier = computed(() => (isApple.value ? "⌘" : "Ctrl"));
const orLabel = computed(() => (zh.value ? "或" : "or"));

const groups = computed<ShortcutGroup[]>(() => [
  {
    id: "navigation",
    title: zh.value ? "导航与窗口" : "Navigation & window",
    columns: [{
      id: "navigation",
      rows: [
        { id: "palette", label: zh.value ? "快速跳转" : "Quick jump", combos: [[modifier.value, "K"]] },
        { id: "toggle-sidebar", label: zh.value ? "切换侧边栏" : "Toggle sidebar", combos: [[modifier.value, "B"]] },
        { id: "new-thread", label: zh.value ? "新建会话" : "New thread", combos: [[modifier.value, "Shift", "O"]] },
        {
          id: "cheatsheet",
          label: zh.value ? "打开快捷键速查" : "Open keyboard shortcuts",
          combos: [[modifier.value, "/"], ["?"]],
        },
        { id: "dismiss", label: zh.value ? "关闭最上层浮层" : "Dismiss the top layer", combos: [["Esc"]] },
      ],
    }],
  },
  {
    id: "conversation",
    title: zh.value ? "对话与输入" : "Conversation & input",
    columns: [{
      id: "conversation",
      rows: [
        { id: "send", label: zh.value ? "发送消息" : "Send message", combos: [["Enter"]], keywords: "send 发送" },
        { id: "newline", label: zh.value ? "输入换行" : "Insert a new line", combos: [["Shift", "Enter"]], keywords: "newline list continue 列表续行 换行 列表" },
        { id: "slash", label: zh.value ? "命令补全" : "Slash commands", combos: [["/"]], keywords: "slash command 命令" },
        { id: "mention", label: zh.value ? "提及成员" : "Mention a teammate", combos: [["@"]], keywords: "mention member 提及 成员" },
        { id: "latest", label: zh.value ? "跳到最新消息" : "Jump to the latest", combos: [["Ctrl", "End"]], keywords: "latest bottom jump 最新消息 跳到" },
        { id: "find-conversation", label: zh.value ? "在当前会话中查找" : "Find in conversation", combos: [[modifier.value, "F"]], keywords: "find search 查找 会话内查找 match case" },
        { id: "inline-code", label: zh.value ? "行内代码包裹 / 解包" : "Toggle inline code", combos: [[modifier.value, "E"]], keywords: "inline code 行内代码 代码 包裹 解包 backtick" },
        { id: "surround-selection", label: zh.value ? "包裹选中文本" : "Surround selected text", combos: [["`"], ["("], ["["], ["{"], ['"']], keywords: "surround wrap selection 包裹 选中 文本 bracket quote" },
        { id: "paste-url-link", label: zh.value ? "选中粘贴网址生成链接" : "Paste URL onto selection as link", combos: [[modifier.value, "V"]], keywords: "paste url link 粘贴 网址 URL 链接 生成链接" },
        { id: "find-case-sensitive", label: zh.value ? "查找时切换区分大小写" : "Toggle match case in find", combos: [[isApple.value ? "⌥" : "Alt", "C"]], keywords: "case sensitive find 区分大小写 大小写 查找 alt+c" },
      ],
    }],
  },
  {
    id: "viewer",
    title: zh.value ? "查看器与工具" : "Viewers & tools",
    columns: [
      {
        id: "images",
        title: zh.value ? "图片" : "Images",
        rows: [
          { id: "zoom-in", label: zh.value ? "放大图片" : "Zoom in on an image", combos: [["+"]] },
          { id: "zoom-out", label: zh.value ? "缩小图片" : "Zoom out of an image", combos: [["-"]] },
          { id: "zoom-reset", label: zh.value ? "还原图片大小" : "Reset the image zoom", combos: [["0"]] },
          { id: "previous-image", label: zh.value ? "上一张图片" : "Previous image", combos: [["←"]] },
          { id: "next-image", label: zh.value ? "下一张图片" : "Next image", combos: [["→"]] },
        ],
      },
      {
        id: "files",
        title: zh.value ? "文件" : "Files",
        rows: [
          { id: "find", label: zh.value ? "在文件中查找" : "Find in an open file", combos: [[modifier.value, "F"]] },
          { id: "save", label: zh.value ? "保存文件修改" : "Save an edited file", combos: [[modifier.value, "S"]] },
        ],
      },
    ],
  },
]);

const query = ref("");
const searchInput = ref<HTMLInputElement | null>(null);
watch(() => props.open, (isOpen) => { if (!isOpen) query.value = ""; });

function rowHaystack(group: ShortcutGroup, column: ShortcutColumn, row: ShortcutRow): string {
  const keycaps = row.combos.map((combo) => combo.join("+")).join(" ");
  const keycapsSpaced = row.combos.map((combo) => combo.join(" ")).join(" ");
  return [row.label, row.keywords ?? "", group.title, column.title ?? "", keycaps, keycapsSpaced]
    .join(" ")
    .toLowerCase();
}
const visibleGroups = computed<ShortcutGroup[]>(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return groups.value;
  const out: ShortcutGroup[] = [];
  for (const group of groups.value) {
    const columns: ShortcutColumn[] = [];
    for (const column of group.columns) {
      const rows = column.rows.filter((row) => rowHaystack(group, column, row).includes(needle));
      if (rows.length) columns.push({ ...column, rows });
    }
    if (columns.length) out.push({ ...group, columns });
  }
  return out;
});
function clearSearch(refocus = true): void {
  query.value = "";
  if (refocus) void nextTick(() => searchInput.value?.focus());
}
function onSearchKeydown(event: KeyboardEvent): void {
  // First Escape (with text) only clears the search — the modal ring hears
  // Escape on document, so swallow it here before it can close the panel.
  if (event.key === "Escape" && query.value) {
    event.preventDefault();
    event.stopPropagation();
    clearSearch(false);
  }
}

const dialogEl = ref<HTMLElement | null>(null);
const titleId = "shortcut-cheatsheet-title";
const descriptionId = "shortcut-cheatsheet-description";

function close(): void {
  emit("close");
}

const DialogA11y = defineComponent({
  setup() {
    useModalA11y(dialogEl, close, {
      initialFocus: () => dialogEl.value?.querySelector<HTMLElement>('[data-test="shortcut-cheatsheet-close"]') ?? null,
    });
    return () => null;
  },
});
</script>

<template>
  <div
    v-if="open"
    class="shortcut-backdrop"
    data-test="shortcut-cheatsheet"
    @click.self="close"
  >
    <DialogA11y />
    <section
      ref="dialogEl"
      class="shortcut-dialog"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="titleId"
      :aria-describedby="descriptionId"
      tabindex="-1"
      data-test="shortcut-cheatsheet-dialog"
      @click.stop
    >
      <header class="shortcut-header">
        <span class="shortcut-icon" aria-hidden="true"><Keyboard :size="18" /></span>
        <div class="shortcut-heading">
          <h2 :id="titleId">{{ zh ? '快捷键速查' : 'Keyboard shortcuts' }}</h2>
          <p :id="descriptionId">{{ zh ? '常用操作的键盘入口' : 'Keyboard access for everyday actions' }}</p>
        </div>
        <button
          type="button"
          class="shortcut-close"
          data-test="shortcut-cheatsheet-close"
          :aria-label="zh ? '关闭快捷键速查' : 'Close keyboard shortcuts'"
          @click="close"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </header>

      <div class="shortcut-search-row">
        <label class="shortcut-search">
          <Search :size="14" aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            data-test="shortcut-cheatsheet-search"
            :aria-label="zh ? '搜索快捷键' : 'Search shortcuts'"
            :placeholder="zh ? '搜索快捷键…' : 'Search shortcuts…'"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="query"
            type="button"
            class="shortcut-search-clear"
            data-test="shortcut-cheatsheet-search-clear"
            :aria-label="zh ? '清空搜索' : 'Clear search'"
            :title="zh ? '清空搜索' : 'Clear search'"
            @click="clearSearch()"
          ><X :size="14" aria-hidden="true" /></button>
        </label>
      </div>

      <div class="shortcut-body">
        <div v-if="!visibleGroups.length" class="shortcut-empty" data-test="shortcut-cheatsheet-empty">
          <p>{{ zh ? '没有匹配的快捷键' : 'No matching shortcuts' }}</p>
          <button type="button" data-test="shortcut-cheatsheet-empty-reset" @click="clearSearch()">
            {{ zh ? '清空搜索' : 'Clear search' }}
          </button>
        </div>
        <section
          v-for="group in visibleGroups"
          :key="group.id"
          class="shortcut-group"
          :data-group="group.id"
          data-test="shortcut-cheatsheet-group"
        >
          <h3>{{ group.title }}</h3>
          <div class="shortcut-columns" :class="{ 'is-split': group.columns.length > 1 }">
            <div
              v-for="column in group.columns"
              :key="column.id"
              class="shortcut-column"
              :data-column="column.id"
            >
              <h4 v-if="group.columns.length > 1">{{ column.title }}</h4>
              <ul>
                <li
                  v-for="row in column.rows"
                  :key="row.id"
                  class="shortcut-row"
                  :data-shortcut="row.id"
                  data-test="shortcut-cheatsheet-row"
                >
                  <span class="shortcut-label">{{ row.label }}</span>
                  <span class="shortcut-keys">
                    <template v-for="(combo, comboIndex) in row.combos" :key="`${row.id}-${comboIndex}`">
                      <span v-if="comboIndex" class="shortcut-or">{{ orLabel }}</span>
                      <span class="shortcut-combo">
                        <template v-for="(key, keyIndex) in combo" :key="`${comboIndex}-${keyIndex}-${key}`">
                          <kbd data-test="shortcut-cheatsheet-kbd">{{ key }}</kbd>
                          <span v-if="keyIndex < combo.length - 1" class="shortcut-plus" aria-hidden="true">+</span>
                        </template>
                      </span>
                    </template>
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </section>
      </div>

      <footer class="shortcut-footer">
        <kbd>Esc</kbd>
        <span>{{ zh ? '关闭速查面板' : 'Close this panel' }}</span>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.shortcut-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 62%, transparent);
  backdrop-filter: blur(6px);
  animation: shortcut-fade 160ms ease-out;
}
.shortcut-dialog {
  display: flex;
  width: min(46rem, 100%);
  max-height: min(44rem, calc(100dvh - 2rem));
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--hairline-strong);
  border-radius: 1.1rem;
  background: color-mix(in srgb, var(--raised) 88%, transparent);
  box-shadow: var(--shadow-dialog);
  -webkit-backdrop-filter: blur(24px) saturate(1.5);
  backdrop-filter: blur(24px) saturate(1.5);
  color: var(--fg);
  animation: shortcut-rise 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.shortcut-header {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 1rem 1.25rem 0.875rem;
  border-bottom: 1px solid var(--hairline);
}
.shortcut-icon {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--hairline));
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--accent) 9%, var(--surface));
  color: var(--accent);
}
.shortcut-heading {
  min-width: 0;
  flex: 1;
}
.shortcut-heading h2 {
  margin: 0;
  font-size: 1rem;
  font-weight: 650;
  letter-spacing: -0.01em;
}
.shortcut-heading p {
  margin: 0.1875rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.shortcut-close {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--fg) 4%, var(--surface));
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.shortcut-close:hover {
  background: color-mix(in srgb, var(--fg) 8%, var(--surface));
  color: var(--fg);
}
.shortcut-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.shortcut-search-row {
  padding: 0.75rem 1.25rem 0;
}
.shortcut-search {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--fg) 4%, var(--surface));
  color: var(--fg-muted);
  padding: 0 0.5rem 0 0.75rem;
}
.shortcut-search:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.shortcut-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
  padding: 0.4375rem 0;
}
.shortcut-search-clear {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.shortcut-search-clear:hover {
  background: color-mix(in srgb, var(--fg) 8%, var(--surface));
  color: var(--fg);
}
.shortcut-search-clear:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.shortcut-empty {
  grid-column: 1 / -1;
  display: grid;
  justify-items: center;
  gap: 0.75rem;
  padding: 2rem 1rem;
  color: var(--fg-muted);
  text-align: center;
}
.shortcut-empty p {
  margin: 0;
  font-size: 0.875rem;
}
.shortcut-empty button {
  min-height: 1.75rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--accent);
  padding: 0.25rem 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.shortcut-empty button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.shortcut-body {
  display: grid;
  min-width: 0;
  flex: 1;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.875rem 1.25rem 1rem;
}
.shortcut-group {
  min-width: 0;
  align-self: start;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--surface) 62%, transparent);
  padding: 0.75rem;
}
.shortcut-group[data-group="viewer"] {
  grid-column: 1 / -1;
}
.shortcut-columns {
  display: grid;
  gap: 0.25rem;
}
.shortcut-columns.is-split {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 1.5rem;
}
.shortcut-column {
  min-width: 0;
}
.shortcut-column h4 {
  margin: 0 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.shortcut-group h3 {
  margin: 0 0 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 650;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.shortcut-group ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.shortcut-row {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 2rem;
  padding: 0.3125rem 0;
}
.shortcut-row + .shortcut-row {
  border-top: 1px solid color-mix(in srgb, var(--hairline) 72%, transparent);
}
.shortcut-label {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.35;
}
.shortcut-keys {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.1875rem;
  margin-left: auto;
}
.shortcut-combo {
  display: inline-flex;
  align-items: center;
  gap: 0.1875rem;
}
.shortcut-or {
  margin: 0 0.0625rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.shortcut-plus {
  color: var(--fg-muted);
  font-size: 0.625rem;
  line-height: 1;
}
kbd {
  display: inline-grid;
  min-width: 1.5rem;
  height: 1.4375rem;
  place-items: center;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.3125rem;
  background: color-mix(in srgb, var(--fg) 3.5%, var(--surface));
  box-shadow: 0 1px 0 var(--hairline-strong), inset 0 1px 0 color-mix(in srgb, white 45%, transparent);
  padding: 0 0.3125rem;
  color: var(--fg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1;
}
.shortcut-footer {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.625rem 1.25rem 0.75rem;
  border-top: 1px solid var(--hairline);
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
@keyframes shortcut-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes shortcut-rise {
  from { opacity: 0; transform: translateY(8px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (max-width: 640px) {
  .shortcut-backdrop {
    align-items: end;
    padding: 0;
  }
  .shortcut-dialog {
    width: 100%;
    max-height: min(88dvh, 48rem);
    border-right: 0;
    border-bottom: 0;
    border-left: 0;
    border-radius: 1rem 1rem 0 0;
  }
  .shortcut-header {
    padding: 0.875rem 1rem 0.75rem;
  }
  .shortcut-body {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.625rem;
    padding: 0.75rem 1rem 1rem;
  }
  .shortcut-columns.is-split {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.375rem;
  }
  .shortcut-close {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
  }
  .shortcut-row {
    min-height: 2.75rem;
    flex-wrap: wrap;
  }
  .shortcut-footer {
    padding-bottom: calc(0.75rem + env(safe-area-inset-bottom));
  }
}
@media (pointer: coarse) {
  .shortcut-search {
    min-height: 44px;
  }
  .shortcut-search-clear,
  .shortcut-empty button {
    min-height: 44px;
    min-width: 44px;
  }
  .shortcut-close {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .shortcut-backdrop,
  .shortcut-dialog {
    animation: none;
  }
  .shortcut-close,
  .shortcut-search-clear {
    transition: none;
  }
}
</style>
