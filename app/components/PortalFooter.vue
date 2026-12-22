<script setup lang="ts">
import { HELP_ARTICLES } from '~/utils/helpArticles'

const props = defineProps<{ section?: string, buildOnly?: boolean, helpOnly?: boolean }>()
const b24 = useB24()
const router = useRouter()
const config = useRuntimeConfig()
const { data: health } = useFetch<{ commit: string | null }>('api/health', { baseURL: config.app.baseURL })
const commit = computed(() => health.value?.commit)
const noteLinks = computed(() => {
  try {
    const value: unknown = JSON.parse(String(config.public.noteLinks || '{}'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : {}
  } catch { return {} }
})
const opening = ref(false)
const inlineHelp = ref(false)
const article = computed(() => HELP_ARTICLES.find(item => item.value === props.section))

async function openHelp() {
  if (opening.value) return
  const noteUrl = noteLinks.value[props.section ?? 'start']
  if (typeof noteUrl === 'string' && noteUrl) {
    try {
      const url = new URL(noteUrl)
      if (url.protocol === 'https:') {
        window.open(url.href, '_blank', 'noopener,noreferrer')
        return
      }
    } catch { /* invalid configuration falls back to local help */ }
  }
  opening.value = true
  try {
    if (!await b24.openPage('aiconnect-help', 'AI Connect — справка', props.section)) {
      if (props.section) inlineHelp.value = true
      else await router.push('/help')
    }
  } finally { opening.value = false }
}
</script>

<template>
  <footer class="flex flex-wrap items-center gap-3 text-xs text-(--ui-color-base-2)">
    <div class="flex items-center gap-4">
      <B24Button
        v-if="!buildOnly && section !== 'help'"
        label="Справка"
        color="air-secondary"
        size="xs"
        :disabled="opening"
        @click="openHelp"
      />
      <a
        v-if="!helpOnly && commit"
        :href="'https://github.com/bx-shef/aiconnect/commit/' + commit"
        target="_blank"
        rel="noopener noreferrer"
        data-testid="build-sha"
      >Сборка {{ commit }}</a>
      <span v-else-if="!helpOnly">Сборка не определена</span>
    </div>
    <B24Card
      v-if="inlineHelp && article"
      class="w-full"
    >
      <h2 class="font-semibold">
        {{ article.label }}
      </h2>
      <p class="my-3 text-sm">
        {{ article.content }}
      </p>
      <B24Button
        label="Закрыть справку"
        color="air-secondary"
        @click="inlineHelp = false"
      />
    </B24Card>
  </footer>
</template>
