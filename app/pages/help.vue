<script setup lang="ts">
import PortalFooter from '~/components/PortalFooter.vue'
import HelpArticleContent from '~/components/HelpArticleContent.vue'
import { HELP_ARTICLES as articles } from '#shared/helpArticles'

const b24 = useB24()
const route = useRoute()
const router = useRouter()

const selected = computed(() => articles.find(article => article.value === route.query.section)?.value ?? 'start')
onMounted(async () => {
  if (await b24.init()) b24.getOrThrow().parent.setTitle('AI Connect — справка')
})
async function back() {
  if (b24.sliderPlace() === 'aiconnect-help') {
    void b24.getOrThrow().parent.closeApplication().catch(() => router.push(route.query.section ? { path: '/settings', query: { section: route.query.section } } : '/app'))
    return
  }
  await router.push(route.query.section ? { path: '/settings', query: { section: route.query.section } } : '/app')
}
</script>

<template>
  <InPortalGate>
    <div class="mx-auto max-w-3xl space-y-5 p-4 sm:p-6">
      <h1 class="text-xl font-semibold">
        Справка AI Connect
      </h1>
      <B24Card>
        <B24Accordion
          :items="[...articles]"
          :default-value="selected"
          type="single"
        >
          <template #body="{ item }">
            <HelpArticleContent :content="item.content ?? ''" />
          </template>
        </B24Accordion>
      </B24Card>
      <B24Button
        label="Назад"
        color="air-secondary"
        @click="back"
      />
      <PortalFooter section="help" />
    </div>
  </InPortalGate>
</template>
