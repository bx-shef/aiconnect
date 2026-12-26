import { SCENARIO_PROMPTS, SITE_BLOCK_TEXT_FIELDS, type ScenarioPrompt, type SiteStructureViolation } from '#shared/productScenarios'
import { SettingsError } from './productProvider'

type JsonObject = Record<string, unknown>
const object = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const string = (value: unknown): value is string => typeof value === 'string'
const nonempty = (value: unknown): value is string => string(value) && Boolean(value.trim())
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(string)
const nullableString = (value: unknown) => value === null || string(value)

const MODERATION_CATEGORIES = new Set(['none', 'csam', 'terrorism', 'drugs', 'weapons', 'fraud_malware', 'human_trafficking', 'forgery', 'gambling', 'war_politics', 'escort', 'alcohol_tobacco', 'medical', 'finance_crypto', 'adult', 'impersonation'])
// Only plausible block counts can become metadata or be quoted in correction prompts.
const MAX_SITE_BLOCK_BOUND = 100

interface ResultConstraints {
  fields?: Record<string, string>
  scriptIds?: number[]
  predefinedScriptId?: number
  criterionNames?: string[]
  enums?: Record<string, unknown[]>
  existingCriteria?: { name: string, description?: string }[]
  siteBlockRange?: [number, number]
  siteNavigationOrder?: boolean
}

function safeSiteBlockRange(range: ResultConstraints['siteBlockRange']): ResultConstraints['siteBlockRange'] {
  if (!range) return undefined
  const [min, max] = range
  return Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && min <= max && max <= MAX_SITE_BLOCK_BOUND
    ? range
    : undefined
}

export class SiteStructureError extends SettingsError {
  constructor(readonly violation: SiteStructureViolation) {
    super(502, 'Invalid scenario result')
  }

  get correction(): string {
    const issue = this.violation
    switch (issue.kind) {
      case 'root': return 'Return exactly one object with a nonempty blocks array and no other keys.'
      case 'blockShape': return `Block ${issue.block} must be an object with exactly these keys: ${SITE_BLOCK_TEXT_FIELDS.join(', ')}, images_count.`
      case 'field': return `In block ${issue.block}, return ${issue.field} as ${issue.field === 'images_count' ? 'a nonnegative integer' : 'a nonempty string'}.`
      case 'blockCount': return `Choose a block count from ${issue.min} to ${issue.max} inclusive before writing the blocks. The previous result had ${issue.actual}. Return exactly the count you choose.`
      case 'navigation': return `The navigation_title of block ${issue.block} was not found in order. After writing all blocks, copy every subsequent navigation_title verbatim into the first block’s content as an ordered menu list, including the final block (even a footer or contact section). Do not omit, shorten, translate or reorder any title.`
    }
  }
}

function validateSiteStructure(value: JsonObject, constraints?: ResultConstraints): void {
  if (Object.keys(value).length !== 1 || !Array.isArray(value.blocks) || !value.blocks.length) {
    throw new SiteStructureError({ kind: 'root' })
  }
  for (const [index, block] of value.blocks.entries()) {
    const number = index + 1
    if (!object(block)) throw new SiteStructureError({ kind: 'blockShape', block: number })
    const field = SITE_BLOCK_TEXT_FIELDS.find(key => !nonempty(block[key]))
    if (field) throw new SiteStructureError({ kind: 'field', block: number, field })
    if (typeof block.images_count !== 'number' || !Number.isSafeInteger(block.images_count) || block.images_count < 0) {
      throw new SiteStructureError({ kind: 'field', block: number, field: 'images_count' })
    }
    if (Object.keys(block).length !== SITE_BLOCK_TEXT_FIELDS.length + 1) {
      throw new SiteStructureError({ kind: 'blockShape', block: number })
    }
  }
  const bounds = safeSiteBlockRange(constraints?.siteBlockRange)
  if (bounds && (value.blocks.length < bounds[0] || value.blocks.length > bounds[1])) {
    throw new SiteStructureError({ kind: 'blockCount', actual: value.blocks.length, min: bounds[0], max: bounds[1] })
  }
  if (constraints?.siteNavigationOrder) {
    const content = String(value.blocks[0].content)
    let cursor = 0
    for (const [offset, block] of value.blocks.slice(1).entries()) {
      const title = String(block.navigation_title)
      const index = content.indexOf(title, cursor)
      if (index < 0) throw new SiteStructureError({ kind: 'navigation', block: offset + 2 })
      cursor = index + title.length
    }
  }
}

export function siteStructureInstructions(code: ScenarioPrompt | undefined, constraints?: ResultConstraints): string {
  if (code !== 'landing_ai_site_structure' || !constraints) return ''
  const range = safeSiteBlockRange(constraints.siteBlockRange)
  const checks = [
    range ? `Count the actual blocks before returning JSON, including the first menu block and the last block. The blocks array must contain ${range[0]} to ${range[1]} entries inclusive.` : '',
    constraints.siteNavigationOrder ? 'Copy each following block’s navigation_title into the first block’s content, in the same order. Write the menu list after all other blocks have been planned. Include the final block, even if it is a footer or contact section. Copy titles verbatim, without shortening or translating them. Verify there is one menu item for each subsequent block before returning JSON.' : ''
  ].filter(Boolean)
  return checks.length ? `\n\nFinal contract checks:\n${checks.join('\n')}` : ''
}

/** The cloud prompt introduces all input tasks as completed, even when the measured completion count is zero. */
export function flowRecommendationInstructions(code: ScenarioPrompt | undefined): string {
  if (code !== 'flows_recommendations') return ''
  return '\n\nFinal factual checks for this flow:\n'
    + 'Use the actual INPUT JSON for all factual claims about observed tasks and outcomes. Use the supplied flow settings as context for recommendations. The examples and the introductory description are not facts about this flow. '
    + 'tasks_by_date.count and avg_daily_tasks_count count created tasks, including unfinished tasks; do not describe them as completed. '
    + 'completed_on_time_tasks_count is the actual number completed on time. A team_efficiency_percentage of 100 or a total_overdue_tasks_count of 0 does not establish that any task has been completed. '
    + 'If completed_on_time_tasks_count is zero, explicitly say that no tasks have yet been recorded as completed on time. '
    + 'Zero average completion time or comments without completed-task observations means there is no supporting measurement; do not claim instant completion, speed, or productivity from it. '
    + 'Do not infer completed tasks, employee productivity, or causal conclusions from missing distributions. Keep the requested language and JSON schema.'
}

/** The cloud product-card template asks for selling points even when CONTEXT contains only the name. */
export function productDescriptionPrompt(provider: unknown, code: unknown, prompt: string, format: unknown): string {
  if (provider !== 'prompt' || code !== 'selling_seo_product_description') return prompt
  const rules = 'Write a concise factual product or service description using exclusively the supplied CONTEXT. '
    + 'Do not invent or infer features, dimensions, materials, quality, reliability, performance, purpose, benefits, certifications, price, warranty, availability, or superiority. '
    + 'When the CONTEXT consists only of a product name and a few attributes, repeat those facts faithfully in one short sentence. '
    + 'For sparse data, you may add a neutral invitation to request specifications; do not add any other product claim. '
    + 'If there is no usable product information, ask for it. Return only the description, in the requested language and format.'
  // The measured open cloud template ends with a dedicated CONTEXT section. Retain the entire section,
  // but remove the competing demand for selling points. Unknown template versions remain intact.
  const header = /^You are a SEO-expert with marketing expertise\. Write in (Русский|English)\.\r?\n/.exec(prompt)
  const context = /^CONTEXT:[ \t]*\r?\n/m.exec(prompt)
  const knownTemplate = header && context
    && prompt.includes('Explore the given CONTEXT about product.')
    && prompt.includes('Return only text with resulted product/service description.')
  if (!knownTemplate || !['default', 'text', 'html'].includes(String(format))) return `${prompt}\n\nFinal factual checks:\n${rules}`
  const output = format === 'html' ? 'Return the description as simple HTML without Markdown fences.' : 'Return only plain text.'
  return `${rules}\nWrite in ${header[1]}. ${output}\n\nCONTEXT:\n${prompt.slice(context.index + context[0].length)}`
}

/** The editor inserts the answer as replacement text, so correction commentary would become content. */
export function correctionOutputInstructions(provider: unknown, code: unknown): string {
  if (provider !== 'prompt' || code !== 'correct_mistakes') return ''
  return '\n\nFinal editor output requirements: When changes are needed, return only the corrected TEXT, preserving its language, meaning, and original formatting. '
    + 'Do not prepend or append an introduction, summary, change log, translation, explanations, labels, or Markdown code fences. '
    + 'On a retry, do not reproduce commentary from a previous answer. If there are no errors, follow the original no-error instruction.'
}

/** Repair only the derived navigation list, after every other site structure check has passed. */
export function repairSiteNavigation(answer: string, constraints?: ResultConstraints): string | undefined {
  const parsed = JSON.parse(answer) as { blocks: JsonObject[] }
  const [menu, ...blocks] = parsed.blocks
  const titles = blocks.map(block => String(block.navigation_title))
  // A multiline or control-bearing title cannot be copied into a one-title-per-line list safely.
  if (titles.some(title => /[\p{Cc}\u2028\u2029]/u.test(title))) return undefined
  const orderedMenu = titles.map(title => `- ${title}`).join('\n')
  // Keep model-authored content for logo, CTA etc. The derived list is authoritative for links.
  menu!.content = `Navigation menu links (use exactly these labels in this order):\n${orderedMenu}\n\nAdditional block content (use the menu list above for navigation links):\n${String(menu!.content)}`
  return validateScenarioResult('landing_ai_site_structure', JSON.stringify(parsed), constraints)
}

function decoded(value: unknown): unknown {
  if (!string(value)) return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function positiveId(value: unknown): number | undefined {
  const id = typeof value === 'number' || (string(value) && /^\d+$/.test(value)) ? Number(value) : 0
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

export function scenarioFieldTypes(markers: unknown): Record<string, string> | undefined {
  if (!object(markers)) return undefined
  const fields = decoded(markers.fields)
  if (!object(fields)) return undefined
  return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => string(entry[1])))
}

/** Retain only small, relevant schema constraints from encrypted request markers. */
export function scenarioConstraints(code: ScenarioPrompt | undefined, markers: unknown, prompt = ''): ResultConstraints | undefined {
  if (code === 'landing_ai_site_structure') {
    // Open cloud prompts specify the allowed range; older closed templates may not expose it.
    const range = /\bcount\s*=\s*independently choose an integer from (\d+)\s+to\s+(\d+)\b/i.exec(prompt)
    const min = positiveId(range?.[1])
    const max = positiveId(range?.[2])
    return {
      siteBlockRange: min !== undefined && max !== undefined ? safeSiteBlockRange([min, max]) : undefined,
      siteNavigationOrder: prompt.includes('The menu items of the first block in `content` must match the `navigation_title` values of the following blocks in the same order.')
    }
  }
  if (!object(markers)) return undefined
  switch (code) {
    case 'extract_form_fields': {
      const enums = decoded(markers.enum_fields_values)
      return {
        fields: scenarioFieldTypes(markers),
        enums: object(enums) ? Object.fromEntries(Object.entries(enums).filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))) : undefined
      }
    }
    case 'dialog_script_selector': {
      const scripts = decoded(markers.scripts)
      return {
        scriptIds: Array.isArray(scripts)
          ? scripts.flatMap((row) => {
              const id = object(row) ? positiveId(row.id) : undefined
              return id ? [id] : []
            })
          : undefined,
        predefinedScriptId: positiveId(markers.predefined_script_id)
      }
    }
    case 'dialog_quality_scorer': {
      const criteria = decoded(markers.criteria)
      return { criterionNames: Array.isArray(criteria) ? criteria.flatMap(row => object(row) && nonempty(row.name) ? [row.name] : []) : undefined }
    }
    case 'dialog_quality_criteria_generator': {
      const criteria = decoded(markers.existing_criteria)
      return {
        existingCriteria: Array.isArray(criteria)
          ? criteria.flatMap(row => object(row) && nonempty(row.name)
              ? [{ name: row.name, ...(string(row.description) ? { description: row.description } : {}) }]
              : [])
          : []
      }
    }
    default:
      return undefined
  }
}

function validFieldValue(type: string, value: unknown): boolean {
  const list = /^list\[(.+)\]$/.exec(type)
  if (list) return Array.isArray(value) && value.every(item => validFieldValue(list[1]!, item))
  switch (type.toLowerCase()) {
    case 'string':
      return string(value)
    case 'date':
      return string(value) && /^\d{2}\.\d{2}\.\d{4}$/.test(value)
    case 'integer':
    case 'int':
      return typeof value === 'number' && Number.isSafeInteger(value)
    case 'number':
    case 'double':
    case 'float':
      return typeof value === 'number' && Number.isFinite(value)
    case 'bool':
    case 'boolean':
      return typeof value === 'boolean'
    default:
      return string(value) || typeof value === 'number' || typeof value === 'boolean'
  }
}

function validFields(value: JsonObject, constraints?: ResultConstraints): boolean {
  const fields = constraints?.fields
  if (!strings(value.comment)) return false
  const fieldNames = Object.keys(value).filter(key => key !== 'comment')
  if (!value.comment.length && !fieldNames.length) return false
  if (fields === undefined) return fieldNames.length === 0
  return fieldNames.every((key) => {
    if (!Object.hasOwn(fields, key)) return false
    if (!validFieldValue(fields[key]!, value[key])) return false
    const enums = constraints?.enums?.[key]
    if (!enums?.length) return true
    const items = Array.isArray(value[key]) ? value[key] as unknown[] : [value[key]]
    return items.every(item => enums.includes(item))
  })
}

function validResult(code: ScenarioPrompt, value: JsonObject, constraints?: ResultConstraints): boolean {
  switch (code) {
    case 'flows_recommendations':
      return strings(value.positive_highlights) && Array.isArray(value.advices)
        && value.positive_highlights.length + value.advices.length > 0
        && value.advices.every(row => object(row) && nonempty(row.factor) && nonempty(row.advice))
    case 'landing_ai_site_input_enhance': {
      const fields = ['category', 'title', 'brief', 'profile', 'audience', 'design', 'offer', 'palette', 'previewPrompt', 'imageStyleBrief', 'seoTitle', 'seoDescription', 'seoKeywords']
      return Object.keys(value).length === fields.length + 1
        && fields.every(field => nonempty(value[field]))
        && Array.isArray(value.domains) && value.domains.length > 0 && value.domains.every(nonempty)
    }
    case 'landing_ai_site_structure': {
      validateSiteStructure(value, constraints)
      return true
    }
    case 'landing_ai_site_moderation':
    case 'landing_markup_site_moderation':
      return string(value.decision) && ['allow', 'soft_block', 'hard_block'].includes(value.decision)
        && string(value.category) && MODERATION_CATEGORIES.has(value.category)
        && (value.decision === 'allow') === (value.category === 'none')
        && (value.decision === 'soft_block' ? nonempty(value.hint) : value.hint === '')
    case 'summarize_transcript_v2':
      return nonempty(value.summary) && (value.data === null || (object(value.data)
        && nullableString(value.data.theme) && nullableString(value.data.product) && nullableString(value.data.intent)))
    case 'extract_form_fields':
      return validFields(value, constraints)
    case 'dialog_script_selector': {
      const selection = value.scriptSelection
      if (!object(selection)) return false
      const scriptId = positiveId(selection.scriptId)
      return scriptId !== undefined
        && typeof selection.confidence === 'number' && selection.confidence >= 0 && selection.confidence <= 100 && nonempty(selection.rationale)
        && (!constraints?.scriptIds?.length || constraints.scriptIds.includes(scriptId))
        && (!constraints?.predefinedScriptId || !constraints.scriptIds?.includes(constraints.predefinedScriptId) || scriptId === constraints.predefinedScriptId)
    }
    case 'dialog_quality_scorer':
      return Array.isArray(value.criteria_scores)
        && value.criteria_scores.every(row => object(row) && nonempty(row.criterion_name) && (typeof row.met === 'boolean' || row.met === null) && string(row.comment))
        && (!constraints?.criterionNames || value.criteria_scores.every(row => constraints.criterionNames!.includes(row.criterion_name)))
        && string(value.recommendations) && Boolean(value.criteria_scores.length || value.recommendations.trim())
    case 'dialog_quality_criteria_generator':
      return nullableString(value.name) && nullableString(value.description) && Array.isArray(value.new_criteria)
        && Boolean(value.new_criteria.length || constraints?.existingCriteria?.length)
        && value.new_criteria.every(row => object(row) && nonempty(row.name) && nonempty(row.description))
    case 'call_scoring':
      return object(value.call_review) && Array.isArray(value.call_review.criteria)
        && value.call_review.criteria.every(row => object(row) && nonempty(row.criterion) && (typeof row.status === 'boolean' || row.status === null) && string(row.explanation))
        && string(value.overall_summary) && string(value.recommendations) && Boolean(value.call_review.criteria.length || value.recommendations.trim())
    case 'client_dialogue_action_extraction':
      return typeof value.is_client === 'boolean' && Array.isArray(value.actions) && value.actions.length <= 5
        && (value.is_client || (nonempty(value.reason_if_is_client_false) && !value.actions.length))
        && value.actions.every(row => object(row) && nonempty(row.title) && row.title.length <= 255
          && string(row.description) && nullableString(row.responsible_person) && nullableString(row.deadline))
    case 'meeting_summarization':
      return Array.isArray(value.call_summary) && value.call_summary.length > 0
        && value.call_summary.every(row => object(row) && string(row.timestamp)
          && /^\d{1,3}:\d{2}(?::\d{2})?–\d{1,3}:\d{2}(?::\d{2})?$/.test(row.timestamp)
          && nonempty(row.title) && nonempty(row.summary))
    default:
      return true
  }
}

/** Validate the actual structured result after restoring personal data. Never create a stub result. */
export function validateScenarioResult(code: ScenarioPrompt | undefined, answer: string, constraints?: ResultConstraints): string {
  if (!code || !SCENARIO_PROMPTS[code].json) return answer
  let parsed: unknown
  try {
    parsed = JSON.parse(answer)
  } catch {
    throw new SettingsError(502, 'Invalid scenario JSON')
  }
  // Tools AI's caller accepts a flat model response and wraps the criteria for CRM.
  if (code === 'call_scoring' && object(parsed) && !object(parsed.call_review) && Array.isArray(parsed.criteria)) {
    parsed = { call_review: { criteria: parsed.criteria }, overall_summary: parsed.overall_summary, recommendations: parsed.recommendations }
    if (object(parsed) && validResult(code, parsed, constraints)) return JSON.stringify(parsed)
  }
  if (code === 'dialog_quality_criteria_generator' && object(parsed) && Array.isArray(parsed.new_criteria)
    && parsed.new_criteria.every(row => object(row) && nonempty(row.name) && nonempty(row.description))) {
    const names = new Set(constraints?.existingCriteria?.map(row => row.name.trim().toLowerCase()) ?? [])
    const descriptions = new Set(constraints?.existingCriteria?.flatMap(row => row.description ? [row.description.trim().toLowerCase()] : []) ?? [])
    const unique = parsed.new_criteria.filter((row) => {
      const name = row.name.trim().toLowerCase()
      const description = row.description.trim().toLowerCase()
      if (names.has(name) || descriptions.has(description)) return false
      names.add(name)
      descriptions.add(description)
      return true
    }).slice(0, 10)
    parsed = { ...parsed, new_criteria: unique }
    if (object(parsed) && validResult(code, parsed, constraints)) return JSON.stringify(parsed)
  }
  if (!object(parsed) || !validResult(code, parsed, constraints)) {
    throw new SettingsError(502, 'Invalid scenario result')
  }
  // JSON-object mode requires the model wrapper, while the landing consumer reads a list of blocks.
  if (code === 'landing_ai_site_structure') return JSON.stringify(parsed.blocks)
  return answer
}
