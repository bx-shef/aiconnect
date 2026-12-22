<script setup lang="ts">
const props = defineProps<{ content: string }>()
interface InlinePart { tag: 'a' | 'strong' | 'span', text: string, href?: string }

function inline(text: string): InlinePart[] {
  return text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\((?:https:\/\/|mailto:)[^)]+\))/g).filter(Boolean).map((part) => {
    const link = /^\[([^\]]+)\]\(((?:https:\/\/|mailto:)[^)]+)\)$/.exec(part)
    if (link?.[1] && link[2]) return { tag: 'a', text: link[1], href: link[2] }
    if (part.startsWith('**') && part.endsWith('**')) return { tag: 'strong', text: part.slice(2, -2) }
    return { tag: 'span', text: part }
  })
}

const blocks = computed(() => props.content.split(/\n\n+/).map((block) => {
  if (block.startsWith('### ')) return { tag: 'h3', lines: [inline(block.slice(4))] }
  if (block.startsWith('## ')) return { tag: 'h2', lines: [inline(block.slice(3))] }
  if (block.startsWith('- ')) return { tag: 'ul', lines: block.split('\n').map(line => inline(line.replace(/^- /, ''))) }
  if (/^\d+\. /.test(block)) return { tag: 'ol', lines: block.split('\n').map(line => inline(line.replace(/^\d+\. /, ''))) }
  return { tag: 'p', lines: [inline(block)] }
}))
</script>

<template>
  <div class="space-y-3 text-sm leading-relaxed">
    <component
      :is="block.tag"
      v-for="(block, blockIndex) in blocks"
      :key="blockIndex"
      :class="{ 'list-disc ps-6 space-y-1': block.tag === 'ul', 'list-decimal ps-6 space-y-1': block.tag === 'ol', 'mt-5 text-base font-semibold': block.tag === 'h2', 'font-semibold': block.tag === 'h3' }"
    >
      <template v-if="block.tag === 'ul' || block.tag === 'ol'">
        <li
          v-for="(line, lineIndex) in block.lines"
          :key="lineIndex"
        >
          <component
            :is="part.tag"
            v-for="(part, partIndex) in line"
            :key="partIndex"
            :href="part.href"
            :target="part.href ? '_blank' : undefined"
            :rel="part.href ? 'noopener noreferrer' : undefined"
            :class="part.href ? 'underline' : undefined"
          >
            {{ part.text }}
          </component>
        </li>
      </template>
      <template v-else>
        <component
          :is="part.tag"
          v-for="(part, partIndex) in block.lines[0]"
          :key="partIndex"
          :href="part.href"
          :target="part.href ? '_blank' : undefined"
          :rel="part.href ? 'noopener noreferrer' : undefined"
          :class="part.href ? 'underline' : undefined"
        >
          {{ part.text }}
        </component>
      </template>
    </component>
  </div>
</template>
