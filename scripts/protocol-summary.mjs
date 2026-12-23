import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const categories = new Set(['text', 'audio', 'call', 'image', 'vision', 'classify'])
const fields = ['prompt', 'payload_provider', 'payload_raw', 'payload_role', 'payload_prompt_text', 'payload_markers', 'response_format', 'context', 'auth', 'callbackUrl', 'errorCallbackUrl', 'ttl', 'bx_module', 'bx_context', 'bx_history', 'bx_history_group_id', 'bx_context_parameters']
const markers = ['user_message', 'original_message', 'current_result', 'language', 'detectEmotions', 'scripts', 'criteria', 'fields', 'enum_fields_values']
const providers = new Set(['prompt', 'audio', 'image', 'vision', 'classify'])
const formats = new Set(['default', 'text', 'html', 'json', 'json_object'])
const observedCodes = new Set([
  'add_encouraging_words', 'continue_task_description', 'correct_mistakes', 'create_checklist', 'dialog_script_selector',
  'explain_this', 'extract_form_fields', 'flows_recommendations', 'improve_writing', 'landing_ai_site_moderation',
  'positive_comment', 'selling_seo_product_description', 'set_ai_session_name', 'simplify_task_description',
  'summarize', 'summarize_transcript_v2', 'translate_en', 'zero_prompt', 'summarize_transcript', 'call_scoring',
  'dialog_quality_scorer', 'dialog_quality_criteria_generator', 'client_dialogue_action_extraction',
  'landing_ai_site_input_enhance', 'landing_ai_site_structure', 'landing_ai_site_block_html',
  'landing_markup_site_moderation', 'meeting_summarization'
])
const digest = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
const code = (value, known) => typeof value === 'string' ? known.has(value) ? value : `unknown:${digest(value)}` : 'absent'
const shape = (body, keys) => keys.filter(key => Object.hasOwn(body, key)).sort().join(',')

try {
  const [filename, ...extra] = process.argv.slice(2)
  if (!filename || extra.length) throw new Error('Usage: node scripts/protocol-summary.mjs <spy-journal.json>')
  const records = JSON.parse(readFileSync(filename, 'utf8'))
  if (!Array.isArray(records)) throw new Error('Expected a journal export array')
  const groups = new Map()
  let skipped = 0
  for (const record of records) {
    const body = record?.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      skipped++
      continue
    }
    const markerObject = body.payload_markers && typeof body.payload_markers === 'object' ? body.payload_markers : {}
    const summary = {
      category: categories.has(record.category) ? record.category : 'unknown',
      provider: code(body.payload_provider, providers), promptCode: code(body.payload_raw, observedCodes), format: code(body.response_format, formats),
      fields: shape(body, fields), markers: shape(markerObject, markers),
      otherFieldCount: Object.keys(body).filter(key => !fields.includes(key)).length,
      otherMarkerCount: Object.keys(markerObject).filter(key => !markers.includes(key)).length
    }
    const key = JSON.stringify(summary)
    const group = groups.get(key) ?? { ...summary, count: 0 }
    group.count++
    groups.set(key, group)
  }
  const result = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)
  process.stdout.write(JSON.stringify({ records: records.length, skipped, groups: result }, null, 2) + '\n')
} catch {
  // JSON parsing may otherwise echo an unmasked fragment of the input file.
  process.stderr.write('Usage: node scripts/protocol-summary.mjs <spy-journal.json> (valid JSON export array required)\n')
  process.exitCode = 1
}
