<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import WorkbenchShell from "../thread/WorkbenchShell.vue";
import { advanceSafeSession, isSafeLocation, workbenchShellKey } from "../lib/safe-session";

const route = useRoute();
const safeSession = ref(isSafeLocation(route.path, route.query.safe));
watch([() => route.path, () => route.query.safe], ([path, safe]) => {
  safeSession.value = advanceSafeSession(safeSession.value, path, safe);
});
const shellKey = computed(() => workbenchShellKey(route.path, safeSession.value));
</script>

<template>
  <WorkbenchShell :key="shellKey" :safe-mode="safeSession" authenticate />
</template>
