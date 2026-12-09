<script setup lang="ts">
import { computed, ref } from "vue";
import { createBotMemoryApi, type BotMemoryApi } from "../lib/bot-memory-api";
import BotMemoryList from "./bot-memory/BotMemoryList.vue";
import BotMemoryDetail from "./bot-memory/BotMemoryDetail.vue";
import BotMemoryEditor from "./bot-memory/BotMemoryEditor.vue";

const props = defineProps<{
  threadId: string;
  locale?: string;
  api?: BotMemoryApi;
  callPluginRpc?: <T>(name: string, input: unknown) => Promise<T>;
}>();
type View = { kind: "list" } | { kind: "detail"; filename: string } | { kind: "edit"; filename?: string };
const view = ref<View>({ kind: "list" });
const api = computed(() => props.api ?? createBotMemoryApi(props.threadId, props.callPluginRpc ? { rpc: props.callPluginRpc } : undefined));
const list = ref<InstanceType<typeof BotMemoryList> | null>(null);
const editor = ref<InstanceType<typeof BotMemoryEditor> | null>(null);

async function flush(): Promise<boolean> {
  if (view.value.kind === "list") return await list.value?.flush() ?? true;
  if (view.value.kind === "edit") return await editor.value?.flush() ?? true;
  return true;
}
async function handleBack(): Promise<boolean> {
  if (view.value.kind === "list") return false;
  if (view.value.kind === "edit") {
    if (!await flush()) return true;
    const filename = editor.value?.savedFilename;
    view.value = filename ? { kind: "detail", filename } : { kind: "list" };
    return true;
  }
  view.value = { kind: "list" };
  return true;
}
async function openDetail(filename: string) {
  if (!await flush()) return;
  view.value = { kind: "detail", filename };
}
async function openCreate() {
  if (!await flush()) return;
  view.value = { kind: "edit" };
}
function finish(filename?: string) {
  view.value = filename ? { kind: "detail", filename } : { kind: "list" };
}
defineExpose({ handleBack, flush, view });
</script>

<template>
  <div class="bot-memory-panel" data-test="bot-memory-panel">
    <BotMemoryList v-if="view.kind === 'list'" :key="threadId" ref="list" :api="api" :locale="locale" @open="openDetail" @create="openCreate" />
    <BotMemoryDetail v-else-if="view.kind === 'detail'" :key="view.filename" :api="api" :filename="view.filename" :locale="locale" @back="handleBack" @edit="filename => view = { kind: 'edit', filename }" @deleted="view = { kind: 'list' }" />
    <BotMemoryEditor v-else :key="view.filename ?? 'new'" ref="editor" :api="api" :filename="view.filename" :locale="locale" @back="handleBack" @done="finish" />
  </div>
</template>

<style scoped>
.bot-memory-panel { box-sizing:border-box; width:min(100%, 760px); min-width:0; margin-inline:auto; padding:1rem; }
@media (max-width:390px) { .bot-memory-panel { padding:.75rem; } }
</style>
