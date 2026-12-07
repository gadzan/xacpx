<script setup lang="ts">
import { computed, ref } from "vue";
import { Check, Copy, X } from "lucide-vue-next";
import { api } from "../api/client";

const emit = defineEmits<{ close: []; created: [] }>();
const props = withDefaults(defineProps<{ locale?: string }>(), { locale: "en" });
const zh = computed(() => props.locale.startsWith("zh"));
const name = ref("");
const command = ref("");
const busy = ref(false);
const copied = ref(false);
const error = ref("");

async function copy(): Promise<void> {
  if (!command.value) return;
  try {
    await navigator.clipboard.writeText(command.value);
  } catch {
    const area = document.createElement("textarea");
    area.value = command.value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  copied.value = true;
}

async function generate(): Promise<void> {
  if (!name.value.trim() || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const issued = await api.post<{ token: string }>("/api/instances/pairing-token", { name: name.value.trim() });
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    command.value = `xacpx channel add relay --url ${protocol}://${location.host} --token ${issued.token}`;
    await copy();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="dialog-scrim" data-test="add-instance-dialog" role="dialog" aria-modal="true" :aria-label="zh ? '配对实例' : 'Pair an instance'" @click.self="emit('close')">
    <div class="dialog-panel">
      <header>
        <h2>{{ zh ? "配对新实例" : "Pair a new instance" }}</h2>
        <button type="button" data-test="add-instance-close" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><X :size="16" /></button>
      </header>
      <label class="field">
        <span>{{ zh ? "机器名称" : "Machine name" }}</span>
        <input v-model="name" data-test="add-instance-name" :placeholder="zh ? '例如 Gadzan-LEGION' : 'e.g. Gadzan-LEGION'" @keydown.enter.prevent="generate" />
      </label>
      <p v-if="error" class="dialog-error" data-test="add-instance-error">{{ error }}</p>
      <template v-if="command">
        <p class="hint">{{ zh ? "在目标机器运行以下命令完成配对：" : "Run this command on the target machine:" }}</p>
        <div class="command-row">
          <code data-test="add-instance-command">{{ command }}</code>
          <button type="button" data-test="add-instance-copy" :aria-label="zh ? '复制命令' : 'Copy command'" @click="copy"><Check v-if="copied" :size="15" /><Copy v-else :size="15" /></button>
        </div>
      </template>
      <footer>
        <button type="button" class="secondary" data-test="add-instance-cancel" @click="emit('close')">{{ zh ? "取消" : "Cancel" }}</button>
        <button v-if="!command" type="button" class="primary" :disabled="busy || !name.trim()" data-test="add-instance-generate" @click="generate">{{ busy ? "…" : zh ? "生成配对命令" : "Generate command" }}</button>
        <button v-else type="button" class="primary" data-test="add-instance-done" @click="emit('created')">{{ zh ? "完成" : "Done" }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.dialog-scrim { position: fixed; inset: 0; z-index: 90; display: grid; place-items: center; padding: 1rem; background: color-mix(in srgb, var(--bg) 62%, transparent); backdrop-filter: blur(6px); }
.dialog-panel { width: min(100%, 32rem); padding: 1rem; border: 1px solid var(--border); border-radius: 0.875rem; background: var(--surface); box-shadow: 0 24px 80px rgb(0 0 0 / 28%); }
.dialog-panel header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 0.875rem; }
.dialog-panel h2 { margin: 0; color: var(--fg); font-size: 1rem; }
.dialog-panel header button { display: grid; width: 2rem; height: 2rem; place-items: center; border: 0; background: transparent; color: var(--fg-muted); cursor: pointer; }
.field { display: flex; flex-direction: column; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; }
.field input { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.625rem; font: inherit; }
.hint { color: var(--fg-muted); font-size: 0.75rem; }
.command-row { display: flex; align-items: stretch; gap: 0.5rem; }
.command-row code { min-width: 0; flex: 1; padding: 0.625rem; overflow-wrap: anywhere; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); font-size: 0.75rem; }
.command-row button { display: grid; width: 2.5rem; place-items: center; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.dialog-panel footer { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
.dialog-panel footer button { min-height: 2.25rem; padding: 0 0.75rem; border: 1px solid var(--border); border-radius: 0.5rem; cursor: pointer; }
.dialog-panel footer .primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.dialog-panel footer .secondary { background: var(--bg); color: var(--fg); }
.dialog-error { color: var(--danger); font-size: 0.75rem; }
</style>
