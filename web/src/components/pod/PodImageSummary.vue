<script setup lang="ts">
import { computed } from "vue"

import type { K8sObject } from "@/api/types"
import { podImageSummary, shortImage } from "@/utils/podImages"

// The image a pod runs, in the page header: visible on every tab, which the
// Containers card on Overview is not — while reading logs or sitting in the
// terminal is exactly when "which build is this?" comes up.
const props = defineProps<{ object: K8sObject }>()

const summary = computed(() => podImageSummary(props.object))
</script>

<template>
  <span
    v-if="summary !== null"
    class="inline-flex min-w-0 max-w-[28rem] items-center gap-1.5 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300"
    :title="summary.title"
  >
    <span class="truncate">{{ shortImage(summary.main.image) }}</span>
    <span v-if="summary.extra > 0" class="shrink-0 text-slate-400">+{{ summary.extra }}</span>
  </span>
</template>
