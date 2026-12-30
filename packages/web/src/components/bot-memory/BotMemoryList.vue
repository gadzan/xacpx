<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { BOT_MEMORY_ABOUT_ME_MAX_BYTES, BOT_MEMORY_TYPES, botMemoryBodyBytes, type BotMemoryApi, type BotMemorySummary } from "../../lib/bot-memory-api";
import { memoryLabels } from "./labels";

const props = defineProps<{ api: BotMemoryApi; locale?: string }>();
const emit = defineEmits<{ open: [filename: string]; create: [] }>();
const l = computed(() => memoryLabels(props.locale));
const entries = ref<BotMemorySummary[]>([]);
const enabled = ref(true);
const about = ref("");
const search = ref("");
const loading = ref(false);
const error = ref("");
const saveState = ref("");
const groups = computed(() => BOT_MEMORY_TYPES.map((type) => ({ type, entries: entries.value.filter((entry) => entry.type === type) })).filter((group) => group.entries.length));
let savedAbout = "";
let draftAbout = "";
let composing = false;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let request = 0;
let saving: Promise<boolean> | undefined;

async function reload() {
  const current = ++request;
  loading.value = true;
  error.value = "";
  try {
    const result = await props.api.list(search.value.trim());
    if (current !== request) return;
    entries.value = result.entries;
    enabled.value = result.enabled;
    if (!saving && about.value === savedAbout) {
      savedAbout = result.aboutMe;
      draftAbout = result.aboutMe;
      about.value = result.aboutMe;
    }
  } catch {
    if (current === request) error.value = l.value.failed;
  } finally {
    if (current === request) loading.value = false;
  }
}

watch(search, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void reload(), 200);
});
watch(() => props.api, () => {
  savedAbout = "";
  draftAbout = "";
  about.value = "";
  search.value = "";
  void reload();
});
onMounted(() => void reload());
onUnmounted(() => {
  clearTimeout(searchTimer);
  clearTimeout(saveTimer);
});

async function toggle() {
  const previous = enabled.value;
  enabled.value = !previous;
  try {
    enabled.value = (await props.api.setConfig({ enabled: enabled.value })).enabled;
  } catch {
    enabled.value = previous;
    error.value = l.value.saveFailed;
  }
}

function onAboutInput(event: Event) {
  about.value = (event.target as HTMLTextAreaElement).value;
  if (composing) return;
  draftAbout = about.value;
  scheduleSave();
}
function onCompositionEnd(event: CompositionEvent) {
  composing = false;
  draftAbout = (event.target as HTMLTextAreaElement).value;
  about.value = draftAbout;
  scheduleSave();
}
function scheduleSave() {
  saveState.value = "";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flush(), 800);
}
async function flush(): Promise<boolean> {
  clearTimeout(saveTimer);
  if (composing) return false;
  draftAbout = about.value;
  if (saving) return saving;
  if (draftAbout === savedAbout) return true;
  if (botMemoryBodyBytes(draftAbout) > BOT_MEMORY_ABOUT_ME_MAX_BYTES) {
    saveState.value = l.value.tooLong;
    return false;
  }
  saving = (async () => {
    try {
      saveState.value = l.value.save;
      while (draftAbout !== savedAbout) {
        const next = draftAbout;
        const result = await props.api.setConfig({ aboutMe: next });
        savedAbout = result.aboutMe;
        enabled.value = result.enabled;
      }
      saveState.value = l.value.saved;
      return true;
    } catch {
      saveState.value = l.value.saveFailed;
      return false;
    }
  })();
  try { return await saving; } finally { saving = undefined; }
}
defineExpose({ flush, reload });
</script>

<template>
  <section class="memory-list" data-test="bot-memory-list">
    <header><h2>{{ l.title }}</h2><button type="button" data-test="memory-create" @click="emit('create')">{{ l.add }}</button></header>
    <label class="memory-switch"><span>{{ l.enabled }}</span><input data-test="memory-enabled" type="checkbox" :checked="enabled" @change="toggle" /></label>
    <label class="memory-about"><span>{{ l.about }}</span><textarea data-test="memory-about" :value="about" :placeholder="l.aboutHint" rows="3" @input="onAboutInput" @compositionstart="composing = true" @compositionend="onCompositionEnd" @blur="flush" /></label>
    <p v-if="saveState" class="memory-note" role="status">{{ saveState }}</p>
    <input v-model="search" data-test="memory-search" type="search" :placeholder="l.search" :aria-label="l.search" />
    <p v-if="error" role="alert">{{ error }} <button type="button" @click="reload">{{ l.retry }}</button></p>
    <p v-else-if="loading && !entries.length">{{ l.loading }}</p>
    <p v-else-if="!groups.length">{{ l.empty }}</p>
    <section v-for="group in groups" :key="group.type" class="memory-group" :data-test="'memory-group-' + group.type">
      <h3>{{ l.types[group.type] }}</h3>
      <button v-for="entry in group.entries" :key="entry.filename" type="button" class="memory-card" data-test="memory-card" @click="emit('open', entry.filename)">
        <strong>{{ entry.title }}</strong><small>{{ entry.preview }}</small>
      </button>
    </section>
  </section>
</template>

<style scoped>
.memory-list { display:grid; gap:1rem; min-width:0; color:var(--fg); font-size:.8125rem; }
header { display:flex; align-items:center; justify-content:space-between; gap:1rem; }
h2,h3,p { margin:0; }
h2 { font-size:.9375rem; } h3 { font-size:.75rem; color:var(--fg-muted); }
button { font:inherit; font-size:.75rem; }
input,textarea { font:inherit; font-size:.8125rem; }
button { cursor:pointer; }
header button { border:0; border-radius:.6rem; padding:.65rem .9rem; background:var(--accent); color:var(--on-accent); }
.memory-switch { display:flex; justify-content:space-between; align-items:center; min-height:44px; font-size:.75rem; }
.memory-switch input { width:1.25rem; height:1.25rem; accent-color:var(--accent); }
.memory-about { display:grid; gap:.4rem; font-size:.75rem; }
textarea,input[type=search] { box-sizing:border-box; width:100%; border:1px solid var(--border); border-radius:.65rem; padding:.7rem; background:var(--surface); color:var(--fg); }
textarea { resize:vertical; min-height:5.5rem; }
.memory-note { color:var(--fg-muted); font-size:.75rem; }
.memory-group { display:grid; gap:.45rem; }
.memory-card { display:grid; gap:.2rem; width:100%; text-align:left; border:1px solid var(--border); border-radius:.7rem; padding:.75rem .85rem; background:var(--surface); color:var(--fg); min-height:60px; }
.memory-card:hover { background: var(--fill-hover); border-color: var(--border-hover); }
.memory-card:focus-visible { border-color: var(--accent); }
.memory-card strong { font-size:.8125rem; }
.memory-card small { color:var(--fg-muted); font-size:.75rem; overflow-wrap:anywhere; }
@media (pointer:coarse) { header button,.memory-card { min-height:44px; } }
</style>
