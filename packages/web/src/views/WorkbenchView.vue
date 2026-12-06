<script setup lang="ts">
import WorkbenchShell from "../thread/WorkbenchShell.vue";
</script>

<template>
  <WorkbenchShell :key="$route.fullPath" authenticate />
</template>
