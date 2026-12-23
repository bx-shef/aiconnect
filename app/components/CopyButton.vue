<script setup lang="ts">
import { copyText } from '~/utils/clipboard'

const props = defineProps<{ value: string, label?: string, compact?: boolean }>()
const toast = useToast()

async function copy() {
  const ok = await copyText(props.value)
  toast.add({
    title: ok ? 'Скопировано' : 'Не удалось скопировать',
    description: ok ? undefined : 'Выделите значение и скопируйте вручную.',
    icon: ok ? 'i-bx24-outline-circle-check' : 'i-bx24-outline-alert',
    duration: ok ? 3000 : 6000
  })
}
</script>

<template>
  <B24Button
    :label="compact ? undefined : label ?? 'Копировать'"
    :aria-label="label ?? 'Копировать'"
    icon="i-bx24-outline-copy"
    size="sm"
    color="air-secondary"
    type="button"
    @click="copy"
  />
</template>
