<script setup lang="ts">
defineProps<{ title: string, hint?: string, collapsed?: boolean }>()
</script>

<template>
  <B24Collapsible
    :default-open="!collapsed"
    :unmount-on-hide="false"
    class="min-w-0 max-w-full rounded-2xl bg-(--ui-color-bg-content-primary)"
  >
    <template #default="{ open }">
      <button
        type="button"
        class="flex w-full items-start justify-between gap-3 px-4 pt-5 pb-3 text-start sm:px-6"
      >
        <span>
          <span class="block text-base font-semibold">{{ title }}</span>
          <span
            v-if="hint"
            class="mt-1 block text-sm text-(--ui-color-base-2)"
          >{{ hint }}</span>
        </span>
        <span
          class="text-(--ui-color-base-3) transition-transform"
          :class="open ? 'rotate-180' : ''"
          aria-hidden="true"
        >⌄</span>
      </button>
    </template>
    <template #content>
      <div class="flex flex-col divide-y divide-(--ui-color-divider-less) px-4 pb-5 sm:px-6">
        <slot />
      </div>
    </template>
  </B24Collapsible>
</template>
