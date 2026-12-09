<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { AlertTriangle, Check, Copy, KeyRound, LoaderCircle, Terminal, X } from "lucide-vue-next";
import { api } from "../api/client";
import { useModalA11y } from "../lib/use-modal-a11y";

const emit = defineEmits<{ close: []; created: [] }>();
const props = withDefaults(defineProps<{ locale?: string }>(), { locale: "en" });
const zh = computed(() => props.locale.startsWith("zh"));
const dialog = ref<HTMLElement | null>(null);
const name = ref("");
const command = ref("");
const busy = ref(false);
const copied = ref(false);
const copyFailed = ref(false);
const error = ref("");
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let disposed = false;

useModalA11y(dialog, () => emit("close"), {
  onEscape: () => busy.value,
  // The panel takes focus so the dialog is announced without ringing a control
  // the user has not reached yet; Tab then moves to the name field.
  initialFocus: () => dialog.value,
});

function close(): void {
  if (busy.value) return;
  emit("close");
}

function flashCopy(next: "copied" | "failed"): void {
  if (copyTimer) clearTimeout(copyTimer);
  copied.value = next === "copied";
  copyFailed.value = next === "failed";
  copyTimer = setTimeout(() => {
    copied.value = false;
    copyFailed.value = false;
    copyTimer = null;
  }, 2400);
}

onBeforeUnmount(() => {
  disposed = true;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
});

async function copy(): Promise<boolean> {
  if (!command.value) return false;
  try {
    await navigator.clipboard.writeText(command.value);
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = command.value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const ok = typeof document.execCommand === "function" && document.execCommand("copy");
      area.remove();
      if (!ok) throw new Error("copy-unavailable");
    } catch {
      flashCopy("failed");
      return false;
    }
  }
  flashCopy("copied");
  return true;
}

async function generate(): Promise<void> {
  if (busy.value) return;
  const trimmed = name.value.trim();
  if (!trimmed) {
    error.value = zh.value ? "先给这台机器起一个名字。" : "Give this machine a name first.";
    return;
  }
  // The command is only runnable if it points somewhere real: refuse to build a
  // `ws://` + empty host or to copy a token the relay never issued.
  if (!location.host) {
    error.value = zh.value ? "无法确定中继地址，请通过浏览器访问控制台后再配对。" : "The relay address is unknown. Open the dashboard in a browser and try again.";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const issued = await api.post<{ token?: string }>("/api/instances/pairing-token", { name: trimmed });
    if (disposed) return;
    const token = typeof issued?.token === "string" ? issued.token.trim() : "";
    if (!token) {
      throw new Error(zh.value ? "中继没有返回配对令牌，请重试。" : "The relay returned no pairing token. Try again.");
    }
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    command.value = `xacpx channel add relay --url ${protocol}://${location.host} --token ${token}`;
    await copy();
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed) busy.value = false;
  }
}

function onNameKeydown(event: KeyboardEvent): void {
  if (event.key.toLowerCase() !== "enter") return;
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  void generate();
}
</script>

<template>
  <div class="dialog-scrim" @click.self="close">
    <section
      ref="dialog"
      class="dialog-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-instance-title"
      tabindex="-1"
      data-test="add-instance-dialog"
      :aria-busy="busy ? 'true' : 'false'"
    >
      <header class="dialog-header">
        <div class="dialog-heading">
          <span class="dialog-avatar" aria-hidden="true"><Terminal :size="16" /></span>
          <div>
            <h2 id="add-instance-title">{{ zh ? "配对新实例" : "Pair a new instance" }}</h2>
            <p>{{ zh ? "在这台机器生成命令，再到目标机器上运行。" : "Generate a command here, then run it on the target machine." }}</p>
          </div>
        </div>
        <button type="button" class="icon-button" data-test="add-instance-close" :aria-label="zh ? '关闭' : 'Close'" :disabled="busy" @click="close"><X :size="16" /></button>
      </header>

      <ol class="pair-steps">
        <li class="pair-step" :data-state="command ? 'done' : 'active'">
          <span class="step-index" aria-hidden="true"><Check v-if="command" :size="12" /><template v-else>1</template></span>
          <div class="step-body">
            <p class="step-title">{{ zh ? "给这台机器起个名字" : "Name this machine" }}</p>
            <label class="field">
              <span class="sr-text">{{ zh ? "机器名称" : "Machine name" }}</span>
              <input
                v-model="name"
                data-test="add-instance-name"
                :placeholder="zh ? '例如 Gadzan-LEGION' : 'e.g. Gadzan-LEGION'"
                maxlength="200"
                :disabled="busy || Boolean(command)"
                @keydown="onNameKeydown"
              />
            </label>
          </div>
        </li>

        <li class="pair-step" :data-state="command ? 'active' : 'idle'">
          <span class="step-index" aria-hidden="true">2</span>
          <div class="step-body">
            <p class="step-title">{{ zh ? "在目标机器运行配对命令" : "Run the pairing command on the target machine" }}</p>
            <template v-if="command">
              <div class="command-row">
                <code data-test="add-instance-command">{{ command }}</code>
                <button
                  type="button"
                  class="copy-button"
                  data-test="add-instance-copy"
                  :data-state="copied ? 'copied' : copyFailed ? 'failed' : 'idle'"
                  :aria-label="zh ? '复制命令' : 'Copy command'"
                  @click="copy"
                >
                  <Check v-if="copied" :size="15" /><AlertTriangle v-else-if="copyFailed" :size="15" /><Copy v-else :size="15" />
                  <span class="copy-label">{{ copied ? (zh ? "已复制" : "Copied") : copyFailed ? (zh ? "复制失败" : "Copy failed") : (zh ? "复制" : "Copy") }}</span>
                </button>
              </div>
              <p v-if="copyFailed" class="copy-hint" role="alert" data-test="add-instance-copy-error">{{ zh ? "无法写入剪贴板，请长按选择命令后手动复制。" : "Could not reach the clipboard — select the command and copy it manually." }}</p>
              <p v-else class="copy-hint" data-test="add-instance-copy-status" aria-live="polite">
                <KeyRound :size="12" aria-hidden="true" />{{ zh ? "令牌只出现这一次，请立即在目标机器上运行。" : "The token is shown once — run the command on the target machine now." }}
              </p>
            </template>
            <p v-else class="step-hint">{{ zh ? "生成命令后会自动复制。" : "The command is generated and copied automatically." }}</p>
          </div>
        </li>
      </ol>

      <p v-if="error" class="dialog-error" role="alert" data-test="add-instance-error">{{ error }}</p>

      <footer class="dialog-footer">
        <button type="button" class="secondary" data-test="add-instance-cancel" :disabled="busy" @click="close">{{ zh ? "取消" : "Cancel" }}</button>
        <button v-if="!command" type="button" class="primary" :disabled="busy || !name.trim()" data-test="add-instance-generate" @click="generate">
          <LoaderCircle v-if="busy" :size="14" class="spinning" aria-hidden="true" />
          {{ busy ? (zh ? "生成中…" : "Generating…") : zh ? "生成配对命令" : "Generate command" }}
        </button>
        <button v-else type="button" class="primary" data-test="add-instance-done" @click="emit('created')">{{ zh ? "完成" : "Done" }}</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.dialog-scrim {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 62%, transparent);
  backdrop-filter: blur(6px);
  animation: dialog-scrim-in 160ms ease-out both;
}
.dialog-panel {
  display: flex;
  width: min(100%, 32rem);
  max-height: min(88dvh, 46rem);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 1rem;
  background: var(--surface);
  box-shadow: 0 24px 80px rgb(0 0 0 / 28%);
  outline: none;
  animation: dialog-panel-in 180ms cubic-bezier(.23, 1, .32, 1) both;
}
.dialog-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 0.875rem 1rem; border-bottom: 1px solid var(--border); }
.dialog-heading { display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
.dialog-avatar {
  display: grid;
  width: 2.25rem;
  height: 2.25rem;
  flex: none;
  place-items: center;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  color: var(--accent);
}
.dialog-header h2 { margin: 0; color: var(--fg); font-size: 1rem; line-height: 1.35; }
.dialog-header p { margin: 0.1875rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.icon-button {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.icon-button:disabled { opacity: 0.45; cursor: default; }
.pair-steps { display: grid; gap: 0.625rem; margin: 0; padding: 1rem; overflow-y: auto; list-style: none; }
.pair-step {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  padding: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--bg);
  transition: border-color 160ms ease, background-color 160ms ease, opacity 160ms ease;
}
.pair-step[data-state="idle"] { opacity: 0.62; }
.pair-step[data-state="active"] { border-color: color-mix(in srgb, var(--accent) 38%, var(--border)); background: color-mix(in srgb, var(--accent) 4%, var(--bg)); }
.pair-step[data-state="done"] { border-color: color-mix(in srgb, var(--success) 30%, var(--border)); }
.step-index {
  display: grid;
  width: 1.5rem;
  height: 1.5rem;
  flex: none;
  place-items: center;
  border-radius: 999px;
  background: var(--fill-strong);
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-weight: 650;
}
.pair-step[data-state="active"] .step-index { background: var(--accent); color: var(--on-accent); }
.pair-step[data-state="done"] .step-index { background: color-mix(in srgb, var(--success) 18%, transparent); color: var(--success); }
.step-body { display: grid; min-width: 0; flex: 1; gap: 0.5rem; }
.step-title { margin: 0; color: var(--fg); font-size: 0.8125rem; font-weight: 600; line-height: 1.4; }
.step-hint { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.field { display: flex; flex-direction: column; gap: 0.25rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.sr-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.field input {
  width: 100%;
  min-height: 2.5rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  outline: none;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.field input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.field input:disabled { color: var(--fg-muted); }
.command-row { display: flex; align-items: stretch; gap: 0.5rem; min-width: 0; }
.command-row code {
  min-width: 0;
  flex: 1;
  padding: 0.5rem 0.625rem;
  overflow-wrap: anywhere;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.5;
  user-select: text;
}
.copy-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.3125rem;
  min-width: 2.5rem;
  min-height: 2.5rem;
  padding: 0 0.625rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
}
.copy-button:hover { background: var(--fill-hover); }
.copy-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.copy-button[data-state="copied"] { border-color: color-mix(in srgb, var(--success) 40%, var(--border)); color: var(--success); }
.copy-button[data-state="failed"] { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); color: var(--danger); }
.copy-label { white-space: nowrap; }
.copy-hint { display: flex; align-items: center; gap: 0.3125rem; margin: 0; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.45; }
.dialog-error { display: flex; margin: 0; padding: 0 1rem 0.5rem; color: var(--danger); font-size: 0.75rem; line-height: 1.5; }
.dialog-footer { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.75rem 1rem 1rem; border-top: 1px solid var(--border); }
.dialog-footer button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  min-height: 2.5rem;
  padding: 0 0.875rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: transform 120ms ease, opacity 140ms ease, background-color 140ms ease;
}
.dialog-footer button:active { transform: scale(0.98); }
.dialog-footer button:disabled { opacity: 0.5; cursor: default; }
.dialog-footer button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.dialog-footer .primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.dialog-footer .secondary { background: transparent; color: var(--fg); }
.spinning { animation: dialog-spin 900ms linear infinite; }
@keyframes dialog-spin { to { transform: rotate(360deg); } }
@keyframes dialog-scrim-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes dialog-panel-in { from { opacity: 0; transform: translateY(10px) scale(0.985); } to { opacity: 1; transform: none; } }
@media (pointer: coarse) {
  .icon-button { width: 2.75rem; height: 2.75rem; }
  .field input, .copy-button, .dialog-footer button { min-height: 2.75rem; }
}
@media (max-width: 640px) {
  .dialog-scrim { align-items: end; padding: 0; }
  .dialog-panel {
    width: 100%;
    max-height: 92dvh;
    border-width: 1px 0 0;
    border-radius: 1rem 1rem 0 0;
    padding-bottom: env(safe-area-inset-bottom, 0);
    animation: dialog-sheet-in 220ms cubic-bezier(.2, .8, .2, 1) both;
  }
  .dialog-footer { display: grid; grid-template-columns: 1fr 1fr; }
}
@keyframes dialog-sheet-in { from { opacity: 0; transform: translateY(28px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .dialog-scrim, .dialog-panel { animation: none; }
  .spinning { animation: none; }
  .icon-button, .pair-step, .field input, .copy-button, .dialog-footer button { transition: none; }
}
</style>
