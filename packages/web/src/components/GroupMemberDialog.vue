<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { threadAvatar } from "../lib/bot-avatar-state";
import { threadProfileId } from "../lib/bot-group-api";
import BotAvatar from "./BotAvatar.vue";
import { useModalA11y } from "../lib/use-modal-a11y";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  existingProfileIds?: string[];
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  added: [];
}>();

const { t } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const selected = ref("");
const role = ref<"member" | "observer">("member");
const busy = ref(false);
const error = ref("");
const existing = computed(() => new Set(props.existingProfileIds ?? []));
const candidates = computed(() => props.store.threadsForKinds(props.scope.instanceId, ["direct"])
  .filter((thread) => thread.status !== "deleted")
  .map((thread) => ({ thread, profileId: threadProfileId(thread) }))
  .filter((entry): entry is { thread: Thread; profileId: string } => Boolean(entry.profileId))
  .filter((entry) => !existing.value.has(entry.profileId)));

function close(): void {
  if (busy.value) return;
  emit("close");
}
useModalA11y(dialog, close);

onMounted(() => {
  if (candidates.value.length) return;
  void props.store.loadThreads({ instanceId: props.scope.instanceId, kind: "direct", limit: 100 }).catch(() => []);
});

async function add(): Promise<void> {
  const profileId = selected.value;
  if (!profileId || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await props.store.mutateParticipant(props.scope, {
      action: "add",
      botId: profileId,
      role: role.value,
    });
    emit("added");
    emit("close");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="group-member-scrim" data-test="group-member-dialog">
      <section ref="dialog" class="group-member-dialog" role="dialog" aria-modal="true" aria-labelledby="group-member-title" tabindex="-1">
        <header class="group-member-header">
          <div>
            <h2 id="group-member-title">{{ t('group.manage.members') }}</h2>
            <p>{{ t('group.manage.membersHint') }}</p>
          </div>
          <button type="button" class="group-member-icon" :aria-label="t('common.close')" data-test="group-member-dialog-close" @click="close"><X :size="16" /></button>
        </header>
        <p v-if="!candidates.length" class="group-member-empty" data-test="group-member-none">{{ t('bot.nav.noOtherBot') }}</p>
        <template v-else>
          <ul class="group-member-candidates">
            <li v-for="candidate in candidates" :key="candidate.profileId">
              <button type="button" class="group-member-candidate" :class="{ selected: selected === candidate.profileId }" :data-test="`group-member-candidate-${candidate.profileId}`" @click="selected = candidate.profileId">
                <BotAvatar :avatar="threadAvatar(candidate.thread)" :driver="candidate.thread.executionDriver" :name="candidate.thread.title" :size="28" />
                <span>{{ candidate.thread.title || candidate.profileId }}</span>
              </button>
            </li>
          </ul>
          <label class="group-member-field">
            <span>{{ t('group.manage.role') }}</span>
            <select v-model="role" data-test="group-member-role">
              <option value="member">{{ t('group.manage.member') }}</option>
              <option value="observer">{{ t('group.manage.observer') }}</option>
            </select>
          </label>
        </template>
        <p v-if="error" class="group-member-error" role="alert" data-test="group-member-error">{{ error }}</p>
        <footer class="group-member-actions">
          <button type="button" class="group-member-secondary" @click="close">{{ t('common.cancel') }}</button>
          <button type="button" class="group-member-primary" data-test="group-member-add" :disabled="!selected || busy" @click="add">
            {{ busy ? t('common.loading') : t('common.add') }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.group-member-scrim { position: fixed; inset: 0; z-index: 80; display: grid; place-items: center; padding: 1rem; background: rgb(0 0 0 / 0.38); }
.group-member-dialog { width: min(26rem, 100%); border: 1px solid var(--border); border-radius: 1rem; background: var(--surface); padding: 1rem; box-shadow: 0 24px 80px rgb(0 0 0 / 0.3); }
.group-member-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.group-member-header h2 { margin: 0; font-size: 1rem; }
.group-member-header p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.group-member-icon { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.group-member-empty { color: var(--fg-muted); font-size: 0.8125rem; }
.group-member-candidates { display: grid; gap: 0.375rem; max-height: 16rem; overflow: auto; margin: 0.75rem 0; padding: 0; list-style: none; }
.group-member-candidate { display: flex; align-items: center; gap: 0.5rem; width: 100%; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); color: var(--fg); padding: 0.4375rem 0.5rem; font: inherit; font-size: 0.8125rem; text-align: left; cursor: pointer; }
.group-member-candidate:hover, .group-member-candidate.selected { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.group-member-field { display: grid; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; }
.group-member-field select { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.375rem 0.5rem; font: inherit; }
.group-member-error { margin: 0.75rem 0 0; color: var(--danger); font-size: 0.75rem; }
.group-member-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
.group-member-actions button { min-height: 2rem; border-radius: 0.5rem; padding: 0 0.875rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.group-member-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.group-member-primary { border: 1px solid var(--accent); background: var(--accent); color: #fff; }
.group-member-primary:disabled { opacity: 0.5; cursor: default; }
@media (max-width: 600px) { .group-member-scrim { place-items: end center; padding: 0; } .group-member-dialog { width: 100%; border-radius: 1rem 1rem 0 0; } }
</style>
