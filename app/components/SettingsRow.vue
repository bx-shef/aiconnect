<script setup lang="ts">
defineProps<{ label: string, hint?: string }>()
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2 py-4 first:pt-2 last:pb-0 sm:flex-row sm:items-start sm:gap-6">
    <div class="shrink-0 sm:w-2/5 sm:pt-2">
      <p class="text-sm font-medium">
        {{ label }}
      </p>
      <p
        v-if="hint"
        class="mt-1 text-xs text-(--ui-color-base-2)"
      >
        {{ hint }}
      </p>
    </div>
    <div class="min-w-0 flex-1">
      <slot />
    </div>
  </div>
</template>
