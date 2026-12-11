<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { BOT_MEMORY_BODY_MAX_BYTES, BOT_MEMORY_TITLE_MAX, BOT_MEMORY_TYPES, botMemoryBodyBytes, isBotMemoryConflict, normalizeBotMemoryTitle, type BotMemoryApi, type BotMemoryDetail, type BotMemoryType } from "../../lib/bot-memory-api";
import { memoryLabels } from "./labels";

const props = defineProps<{ api: BotMemoryApi; filename?: string | null; locale?: string }>();
const emit = defineEmits<{ done: [filename?: string]; back: []; changed: [] }>();
const l = computed(() => memoryLabels(props.locale));
const saved = ref<BotMemoryDetail | null>(null);
const latest = ref<BotMemoryDetail | null>(null);
const title = ref("");
const body = ref("");
const type = ref<BotMemoryType>("user");
const loading = ref(false);
const state = ref("");
const conflict = ref(false);
const savedFilename = computed(() => saved.value?.filename);
const valid = computed(() => !!normalizeBotMemoryTitle(title.value) && !!body.value.trim() && title.value.length <= BOT_MEMORY_TITLE_MAX && botMemoryBodyBytes(body.value) <= BOT_MEMORY_BODY_MAX_BYTES);
let draftTitle = "";
let draftBody = "";
let titleComposing = false;
let bodyComposing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<boolean> | undefined;
let epoch = 0;

async function load() {
  const current = ++epoch;
  clearTimeout(timer);
  saved.value = null;
  latest.value = null;
  conflict.value = false;
  state.value = "";
  title.value = body.value = draftTitle = draftBody = "";
  type.value = "user";
  if (!props.filename) return;
  loading.value = true;
  try {
    const entry = await props.api.read(props.filename);
    if (current !== epoch) return;
    saved.value = entry;
    title.value = draftTitle = entry.title;
    body.value = draftBody = entry.body;
    type.value = entry.type;
  } catch {
    if (current === epoch) state.value = l.value.failed;
  } finally {
    if (current === epoch) loading.value = false;
  }
}
onMounted(() => void load());
watch(() => [props.api, props.filename], () => void load());
onUnmounted(() => {
  epoch += 1;
  clearTimeout(timer);
});

function schedule() {
  state.value = "";
  if (conflict.value) return;
  clearTimeout(timer);
  timer = setTimeout(() => void flush(), 800);
}
function titleInput(event: Event) {
  title.value = (event.target as HTMLInputElement).value;
  if (!titleComposing) { draftTitle = title.value; schedule(); }
}
function titleEnd(event: CompositionEvent) {
  titleComposing = false;
  title.value = draftTitle = (event.target as HTMLInputElement).value;
  schedule();
}
function bodyInput(event: Event) {
  body.value = (event.target as HTMLTextAreaElement).value;
  if (!bodyComposing) { draftBody = body.value; schedule(); }
}
function bodyEnd(event: CompositionEvent) {
  bodyComposing = false;
  body.value = draftBody = (event.target as HTMLTextAreaElement).value;
  schedule();
}
function dirty() {
  if (!saved.value) return !!(draftTitle || draftBody);
  return normalizeBotMemoryTitle(draftTitle) !== saved.value.title || draftBody.trim() !== saved.value.body;
}
async function flush(): Promise<boolean> {
  clearTimeout(timer);
  if (titleComposing || bodyComposing || conflict.value) return false;
  draftTitle = title.value;
  draftBody = body.value;
  if (inFlight) return inFlight;
  if (!dirty()) return true;
  if (!valid.value) {
    state.value = !title.value.trim() || !body.value.trim() ? l.value.required : l.value.tooLong;
    return false;
  }
  const current = epoch;
  const targetApi = props.api;
  inFlight = (async () => {
    try {
      state.value = l.value.save;
      while (dirty()) {
        if (current !== epoch) return false;
        const nextTitle = normalizeBotMemoryTitle(draftTitle);
        const nextBody = draftBody.trim();
        const entry = saved.value
          ? await targetApi.update({ filename: saved.value.filename, title: nextTitle, body: nextBody, expectedUpdatedAt: saved.value.updatedAt })
          : await targetApi.create({ type: type.value, title: nextTitle, body: nextBody });
        if (current !== epoch) return false;
        saved.value = entry;
        emit("changed");
        if (!valid.value && dirty()) {
          state.value = !title.value.trim() || !body.value.trim() ? l.value.required : l.value.tooLong;
          return false;
        }
      }
      if (current === epoch) state.value = l.value.saved;
      return true;
    } catch (cause) {
      if (current !== epoch) return false;
      if (isBotMemoryConflict(cause) && saved.value) {
        conflict.value = true;
        state.value = l.value.conflict;
        try {
          const next = await targetApi.read(saved.value.filename);
          if (current === epoch) latest.value = next;
        } catch {
          if (current === epoch) latest.value = null;
        }
      } else state.value = l.value.saveFailed;
      return false;
    }
  })();
  try { return await inFlight; } finally { inFlight = undefined; }
}
async function resolveLatest() {
  const entry = latest.value ?? (saved.value ? await props.api.read(saved.value.filename) : null);
  if (!entry) return;
  saved.value = entry;
  title.value = draftTitle = entry.title;
  body.value = draftBody = entry.body;
  conflict.value = false;
  latest.value = null;
  state.value = l.value.saved;
}
async function keepMine() {
  const entry = latest.value ?? (saved.value ? await props.api.read(saved.value.filename) : null);
  if (!entry) return;
  saved.value = entry;
  conflict.value = false;
  latest.value = null;
  await flush();
}
async function finish() {
  if (!valid.value) {
    state.value = !title.value.trim() || !body.value.trim() ? l.value.required : l.value.tooLong;
    return;
  }
  if (await flush()) emit("done", saved.value?.filename);
}
defineExpose({ flush, savedFilename });
</script>

<template>
  <section class="memory-editor" data-test="bot-memory-editor">
    <header><button type="button" @click="emit('back')">{{ l.back }}</button><button type="button" data-test="memory-done" :disabled="loading" @click="finish">{{ l.done }}</button></header>
    <p v-if="loading">{{ l.loading }}</p>
    <template v-else>
      <div v-if="conflict" class="memory-conflict" role="alert" data-test="memory-conflict">
        <p>{{ l.conflict }}</p>
        <p v-if="latest" class="memory-latest">{{ latest.title }}</p>
        <button type="button" data-test="memory-use-latest" @click="resolveLatest">{{ l.latest }}</button>
        <button type="button" data-test="memory-keep-mine" @click="keepMine">{{ l.mine }}</button>
      </div>
      <label v-if="!saved" class="memory-field"><span>{{ l.types.user }}</span><select v-model="type" data-test="memory-type"><option v-for="item in BOT_MEMORY_TYPES" :key="item" :value="item">{{ l.types[item] }}</option></select></label>
      <label class="memory-field"><span>{{ l.titleField }}</span><input data-test="memory-title" :value="title" :maxlength="BOT_MEMORY_TITLE_MAX" @input="titleInput" @compositionstart="titleComposing = true" @compositionend="titleEnd" @blur="flush" /></label>
      <label class="memory-field"><span>{{ l.bodyField }}</span><textarea data-test="memory-body" :value="body" rows="12" @input="bodyInput" @compositionstart="bodyComposing = true" @compositionend="bodyEnd" @blur="flush" /></label>
      <p v-if="state" role="status" :class="{ error: state === l.saveFailed || state === l.required || state === l.tooLong }">{{ state }}</p>
    </template>
  </section>
</template>

<style scoped>
.memory-editor { display:grid; gap:1rem; color:var(--fg); min-width:0; font-size:.8125rem; }
header { display:flex; justify-content:space-between; }
.memory-field { display:grid; gap:.4rem; font-size:.75rem; }
input,textarea,select { box-sizing:border-box; width:100%; font:inherit; font-size:.8125rem; border:1px solid var(--border); border-radius:.6rem; padding:.65rem; background:var(--surface); color:var(--fg); }
textarea { resize:vertical; min-height:12rem; }
button { font:inherit; font-size:.75rem; border:1px solid var(--border); border-radius:.6rem; background:var(--surface); color:var(--fg); padding:.45rem .8rem; min-height:36px; cursor:pointer; }
header button:last-child { background:var(--accent); color:var(--on-accent,white); border-color:var(--accent); }
.memory-conflict { border-left:2px solid var(--danger); padding:.4rem .8rem; }
.memory-conflict p { margin:.2rem 0 .7rem; } .memory-conflict button { margin-right:.4rem; }
.memory-latest { color:var(--fg-muted); font-size:.75rem; } .error { color:var(--danger); }
@media (pointer:coarse) { button,select,input { min-height:44px; } }
</style>
