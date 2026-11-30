<script setup lang="ts">
import { computed } from "vue"

import type { K8sObject } from "@/api/types"
import { podContainerImages, shortDigest, type ContainerImage } from "@/utils/podImages"
import { NEUTRAL_TEXT_CLASS, statusTextClass } from "@/utils/statusColors"

// A Pod's containers and the image each one runs. The Spec tree holds the same
// information, but behind a collapsed item titled with the container's name
// alone — the image, the thing most often looked for, is two clicks away.
const props = defineProps<{ object: K8sObject }>()

const rows = computed(() => podContainerImages(props.object))

// Colored by the reason alone: "Terminated: OOMKilled" as a whole is not a
// status word the classifier knows, "OOMKilled" is.
function stateClass(row: ContainerImage): string {
  return statusTextClass(row.state?.reason ?? "") ?? NEUTRAL_TEXT_CLASS
}
</script>

<template>
  <section
    v-if="rows.length > 0"
    class="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900"
  >
    <h3 class="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-400">Containers</h3>
    <div class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-slate-200 text-left text-xs uppercase text-slate-400 dark:border-slate-700">
            <th class="py-1.5 pr-3">Container</th>
            <th class="py-1.5 pr-3">Image</th>
            <th class="py-1.5 pr-3">State</th>
            <th class="py-1.5">Restarts</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in rows"
            :key="`${row.kind}/${row.name}`"
            class="border-b border-slate-100 align-top dark:border-slate-800"
          >
            <td class="py-1.5 pr-3 font-medium">
              {{ row.name }}
              <span
                v-if="row.kind !== 'container'"
                class="ml-1 rounded bg-slate-100 px-1.5 py-0.5 align-middle text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400"
              >
                {{ row.kind }}
              </span>
            </td>
            <td class="py-1.5 pr-3">
              <div class="break-all font-mono text-xs">{{ row.image }}</div>
              <div
                v-if="row.digest !== null"
                class="font-mono text-[11px] text-slate-400"
                :title="row.digest"
              >
                {{ shortDigest(row.digest) }}
              </div>
            </td>
            <td class="py-1.5 pr-3 whitespace-nowrap" :class="stateClass(row)">
              {{ row.state?.label ?? "—" }}
            </td>
            <td class="py-1.5">{{ row.restarts ?? "—" }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
