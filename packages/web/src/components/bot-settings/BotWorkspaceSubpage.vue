<script setup lang="ts">
import { FolderLock, FolderPlus, Link2 } from "lucide-vue-next";
import type { Workspace } from "@ganglion/xacpx-relay-protocol";
import { botSettingsText } from "./labels";

const props = defineProps<{
  projects: Workspace[];
  workspaceLabel: string;
  dedicated: boolean;
  busy: boolean;
  locale?: string;
}>();
const linked = defineModel<string[]>("linked", { required: true });
const emit = defineEmits<{ createWorkspace: []; change: [] }>();
const text = (key: Parameters<typeof botSettingsText>[1]) => botSettingsText(props.locale, key);

function toggle(id: string): void {
  linked.value = linked.value.includes(id)
    ? linked.value.filter((entry) => entry !== id)
    : [...linked.value, id];
  emit("change");
}
</script>

<template>
  <div class="bot-settings-subpage" data-test="bot-settings-workspace">
    <section class="bot-settings-card" data-test="bot-edit-workspace">
      <header>
        <h3><FolderLock :size="15" aria-hidden="true" />{{ text("privateWorkspace") }}</h3>
        <span class="bot-settings-chip" :class="{ 'is-warning': !dedicated }">{{ dedicated ? text("privateWorkspace") : text("workspaceNotSet") }}</span>
      </header>
      <p class="bot-settings-hint">{{ text("privateWorkspaceHint") }}</p>
      <strong class="bot-settings-path">{{ workspaceLabel || text("workspaceMissing") }}</strong>
      <button v-if="!dedicated" type="button" class="bot-settings-button" :disabled="busy" data-test="bot-edit-workspace-create" @click="emit('createWorkspace')">
        <FolderPlus :size="15" aria-hidden="true" />{{ busy ? text("creating") : text("createPrivateWorkspace") }}
      </button>
    </section>

    <section class="bot-settings-card" data-test="bot-linked-projects">
      <header>
        <h3><Link2 :size="15" aria-hidden="true" />{{ text("linkedProjects") }}</h3>
        <span>{{ linked.length }}/{{ projects.length }}</span>
      </header>
      <p class="bot-settings-hint">{{ text("linkedProjectsHint") }}</p>
      <p v-if="!projects.length" class="bot-settings-empty">{{ text("noLinkedProjects") }}</p>
      <label v-for="project in projects" :key="project.id" class="bot-settings-project" :class="{ 'is-linked': linked.includes(project.id) }">
        <input
          type="checkbox"
          :checked="linked.includes(project.id)"
          :data-test="`bot-linked-project-${project.id}`"
          @change="toggle(project.id)"
        />
        <span>
          <strong>{{ project.name || project.id }}</strong>
          <small>{{ project.cwd }}</small>
        </span>
      </label>
    </section>
  </div>
</template>
