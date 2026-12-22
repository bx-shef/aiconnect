<script setup lang="ts">
import { HELP_ARTICLES } from '#shared/helpArticles'
import CopyButton from '~/components/CopyButton.vue'
import HelpArticleContent from '~/components/HelpArticleContent.vue'

const props = defineProps<{ section?: string, buildOnly?: boolean, helpOnly?: boolean }>()
const b24 = useB24()
const api = useApi()
const router = useRouter()
const config = useRuntimeConfig()
const { data: health } = useFetch<{ commit: string | null }>('api/health', { baseURL: config.app.baseURL })
const commit = computed(() => health.value?.commit)
const opening = ref(false)
const inlineHelp = ref(false)
const article = computed(() => HELP_ARTICLES.find(item => item.value === props.section))

async function openHelp() {
  if (opening.value) return
  opening.value = true
  try {
    const note = await api.get<{ articles: Record<string, number> }>('/api/settings/note', 5000).catch(() => null)
    const articleId = note?.articles[props.section ?? 'start']
    if (articleId) {
      const slider = b24.getOrThrow().slider
      try {
        await slider.openPath(slider.getUrl('/note/document/' + articleId + '/'), 1000)
        return
      } catch { /* fallback remains available when Note is inaccessible */ }
    }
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
      <CopyButton
        v-if="!helpOnly && commit"
        :value="commit"
        label="Копировать номер сборки"
        compact
      />
      <span v-else-if="!helpOnly">Сборка не определена</span>
    </div>
    <B24Card
      v-if="inlineHelp && article"
      class="w-full"
    >
      <h2 class="font-semibold">
        {{ article.label }}
      </h2>
      <HelpArticleContent
        :content="article.content"
        class="my-3"
      />
      <B24Button
        label="Закрыть справку"
        color="air-secondary"
        @click="inlineHelp = false"
      />
    </B24Card>
  </footer>
</template>
