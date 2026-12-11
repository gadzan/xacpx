<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { BotMemoryApi, BotMemoryDetail } from "../../lib/bot-memory-api";
import { isBotMemoryConflict } from "../../lib/bot-memory-api";
import { confirm } from "../../lib/use-confirm";
import StreamMarkdown from "../StreamMarkdown.vue";
import { memoryLabels } from "./labels";

const props = defineProps<{ api: BotMemoryApi; filename: string; locale?: string }>();
const emit = defineEmits<{ back: []; edit: [filename: string]; deleted: [] }>();
const l = computed(() => memoryLabels(props.locale));
const entry = ref<BotMemoryDetail | null>(null);
const error = ref("");
const busy = ref(false);
const changed = ref(false);
async function reload() {
  error.value = "";
  try { entry.value = await props.api.read(props.filename); }
  catch { error.value = l.value.failed; }
}
onMounted(() => void reload());
watch(() => [props.api, props.filename], () => void reload());
async function remove() {
  if (!entry.value || busy.value) return;
  const ok = await confirm({ title: l.value.deleteTitle, message: l.value.deleteMessage, confirmLabel: l.value.deleteConfirm, tone: "danger" });
  if (!ok) return;
  busy.value = true;
  try {
    await props.api.delete({ filename: entry.value.filename, expectedUpdatedAt: entry.value.updatedAt });
    emit("deleted");
  } catch (cause) {
    if (isBotMemoryConflict(cause)) {
      changed.value = true;
      await reload();
    } else error.value = l.value.saveFailed;
  } finally { busy.value = false; }
}
</script>

<template>
  <section class="memory-detail" data-test="bot-memory-detail">
    <header><button type="button" @click="emit('back')">{{ l.back }}</button><span v-if="entry">{{ l.types[entry.type] }}</span></header>
    <p v-if="error" role="alert">{{ error }} <button type="button" @click="reload">{{ l.retry }}</button></p>
    <p v-else-if="!entry">{{ l.loading }}</p>
    <template v-else>
      <p v-if="changed" role="alert" data-test="memory-detail-conflict">{{ l.changed }}</p>
      <h2>{{ entry.title }}</h2>
      <time :datetime="entry.updatedAt">{{ new Date(entry.updatedAt).toLocaleString(locale?.startsWith('zh') ? 'zh-CN' : 'en') }}</time>
      <StreamMarkdown class="memory-body" :text="entry.body" />
      <footer>
        <button type="button" data-test="memory-edit" @click="emit('edit', entry.filename)">{{ l.edit }}</button>
        <button type="button" data-test="memory-delete" :disabled="busy" @click="remove">{{ l.remove }}</button>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.memory-detail { display:grid; gap:1rem; min-width:0; color:var(--fg); font-size:.8125rem; }
header,footer { display:flex; align-items:center; gap:.75rem; }
header { justify-content:space-between; } footer { margin-top:.5rem; }
h2,p { margin:0; } h2 { overflow-wrap:anywhere; font-size:.9375rem; }
time,header span { color:var(--fg-muted); font-size:.75rem; }
button { font:inherit; font-size:.75rem; min-height:36px; border:1px solid var(--border); border-radius:.6rem; background:var(--surface); color:var(--fg); padding:.4rem .75rem; cursor:pointer; }
footer button:last-child { color:var(--danger); }
.memory-body { user-select:text; -webkit-user-select:text; min-width:0; overflow-wrap:anywhere; font-size:.8125rem; }
[role=alert] { color:var(--danger); }
@media (pointer:coarse) { button { min-height:44px; } }
</style>
