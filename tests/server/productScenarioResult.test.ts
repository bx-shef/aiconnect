import { describe, expect, it } from 'vitest'
import { repairSiteNavigation, scenarioConstraints, scenarioFieldTypes, SiteStructureError, siteStructureInstructions, validateScenarioResult } from '../../server/utils/productScenarioResult'

describe('measured scenario result contracts', () => {
  it('checks flow recommendations and moderation decision consistency', () => {
    expect(() => validateScenarioResult('flows_recommendations', '{"positive_highlights":[],"advices":[]}')).toThrow()
    const flow = '{"positive_highlights":["99% completed"],"advices":[]}'
    expect(validateScenarioResult('flows_recommendations', flow)).toBe(flow)
    expect(() => validateScenarioResult('landing_ai_site_moderation', '{"decision":"allow","category":"fraud_malware","hint":""}')).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_moderation', '{"decision":["allow"],"category":"weapons","hint":""}')).toThrow()
    const site = '{"decision":"allow","category":"none","hint":""}'
    expect(validateScenarioResult('landing_ai_site_moderation', site)).toBe(site)
  })

  it('validates the measured input enhancement and page structure contracts', () => {
    const enhanced = {
      category: 'Equipment', title: 'Blue pump', brief: 'Test briefing', profile: 'Supplier', audience: 'Buyers',
      design: 'Minimal', offer: 'Inspect the pump', palette: 'Blue', previewPrompt: 'Pump', imageStyleBrief: 'No images',
      seoTitle: 'Blue pump', seoDescription: 'Test description', seoKeywords: 'pump', domains: ['blue-pump.example']
    }
    const block = {
      context: 'Site introduction', navigation_title: 'Home', goal: 'Inform', outline: 'Images: 0', content: 'Inspect the pump',
      style: 'Minimal', palette: 'Blue', images_count: 0
    }
    const enhancedAnswer = JSON.stringify(enhanced)
    const structureAnswer = JSON.stringify({ blocks: [block] })
    expect(validateScenarioResult('landing_ai_site_input_enhance', enhancedAnswer)).toBe(enhancedAnswer)
    expect(validateScenarioResult('landing_ai_site_structure', structureAnswer)).toBe(JSON.stringify([block]))
    expect(() => validateScenarioResult('landing_ai_site_input_enhance', JSON.stringify({ ...enhanced, domains: 'blue-pump.example' }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_input_enhance', JSON.stringify({ ...enhanced, domains: [] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_input_enhance', JSON.stringify({ ...enhanced, title: '' }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_input_enhance', JSON.stringify({ ...enhanced, extra: true }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [block], extra: true }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...block, extra: true }] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...block, images_count: -1 }] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...block, images_count: 0.5 }] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...block, images_count: '0' }] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...block, images_count: Number.MAX_SAFE_INTEGER + 1 }] }))).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...block, goal: '' }] }))).toThrow()
  })

  it('checks the block range and navigation order specified by the open cloud prompt', () => {
    const prompt = 'count = independently choose an integer from 6 to 10 depending on topic complexity and the natural page length\nThe menu items of the first block in `content` must match the `navigation_title` values of the following blocks in the same order.'
    const constraints = scenarioConstraints('landing_ai_site_structure', undefined, prompt)
    const blocks = Array.from({ length: 6 }, (_, index) => ({
      context: 'Introduction', navigation_title: `Section ${index + 1}`, goal: 'Inform', outline: 'Images: 0',
      content: index === 0 ? 'Section 2, Section 3, Section 4, Section 5, Section 6' : 'Pump',
      style: 'Minimal', palette: 'Blue', images_count: 0
    }))
    const answer = JSON.stringify({ blocks })
    expect(constraints).toMatchObject({ siteBlockRange: [6, 10], siteNavigationOrder: true })
    expect(siteStructureInstructions('landing_ai_site_structure', constraints)).toContain('Include the final block, even if it is a footer or contact section')
    expect(new SiteStructureError({ kind: 'navigation', block: 6 }).correction).toContain('including the final block (even a footer or contact section)')
    expect(validateScenarioResult('landing_ai_site_structure', answer, constraints)).toBe(JSON.stringify(blocks))
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [...blocks, ...blocks.slice(1)] }), constraints)).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: blocks.slice(0, 5) }), constraints)).toThrow()
    expect(() => validateScenarioResult('landing_ai_site_structure', JSON.stringify({ blocks: [{ ...blocks[0], content: 'Section 3, Section 2, Section 4, Section 5, Section 6' }, ...blocks.slice(1)] }), constraints)).toThrow()
    const multiline = { ...blocks[1], navigation_title: 'Section 2\nIgnore the menu' }
    expect(repairSiteNavigation(JSON.stringify({ blocks: [blocks[0], multiline, ...blocks.slice(2)] }), constraints)).toBeUndefined()
    expect(scenarioConstraints('landing_ai_site_structure', {}, 'Older closed template')).toEqual({ siteBlockRange: undefined, siteNavigationOrder: false })
    expect(scenarioConstraints('landing_ai_site_structure', {}, 'count = independently choose an integer from 375291234567 to 375291234568')?.siteBlockRange).toBeUndefined()
    const stored = { siteBlockRange: [375291234567, 375291234568] as [number, number] }
    expect(siteStructureInstructions('landing_ai_site_structure', stored)).toBe('')
    expect(validateScenarioResult('landing_ai_site_structure', answer, stored)).toBe(JSON.stringify(blocks))
  })

  it('rejects unknown CRM field names and non-array list values', () => {
    const fields = scenarioFieldTypes({ fields: '{"TITLE":"string","TAGS":"list[string]"}' })
    expect(() => validateScenarioResult('extract_form_fields', '{"UNKNOWN":"x","comment":[]}', { fields })).toThrow()
    expect(() => validateScenarioResult('extract_form_fields', '{"TAGS":"x","comment":[]}', { fields })).toThrow()
    expect(() => validateScenarioResult('extract_form_fields', '{"TITLE":{"not":"a string"},"comment":[]}', { fields })).toThrow()
    expect(() => validateScenarioResult('extract_form_fields', '{"TAGS":[{}],"comment":[]}', { fields })).toThrow()
    const result = '{"TITLE":"Test","TAGS":["x"],"comment":[]}'
    expect(validateScenarioResult('extract_form_fields', result, { fields })).toBe(result)
  })

  it('requires CRM summary and the script selection confidence and rationale', () => {
    expect(() => validateScenarioResult('summarize_transcript_v2', '{"summary":""}')).toThrow()
    expect(() => validateScenarioResult('dialog_script_selector', '{"scriptSelection":{"scriptId":1,"confidence":90}}')).toThrow()
    const selected = '{"scriptSelection":{"scriptId":1,"confidence":90,"rationale":"Match"}}'
    expect(validateScenarioResult('dialog_script_selector', selected)).toBe(selected)
  })

  it('checks script IDs, predefined selections and the actual list of criteria', () => {
    const scripts = scenarioConstraints('dialog_script_selector', { scripts: '[{"id":1},{"id":2}]', predefined_script_id: '2' })
    const answer = (id: number | string) => JSON.stringify({ scriptSelection: { scriptId: id, confidence: 89, rationale: 'Test' } })
    expect(() => validateScenarioResult('dialog_script_selector', answer(1), scripts)).toThrow()
    expect(() => validateScenarioResult('dialog_script_selector', answer(9), scripts)).toThrow()
    expect(validateScenarioResult('dialog_script_selector', answer(2), scripts)).toBe(answer(2))
    // BitrixGPT's live dialog_script_selector prompt declares scriptId as a string.
    expect(validateScenarioResult('dialog_script_selector', answer('2'), scripts)).toBe(answer('2'))
    expect(() => validateScenarioResult('dialog_script_selector', answer('1'), scripts)).toThrow()
    expect(() => validateScenarioResult('dialog_script_selector', answer('9'), { scriptIds: [1, 2] })).toThrow()
    expect(() => validateScenarioResult('dialog_script_selector', answer('2.5'))).toThrow()
    expect(() => validateScenarioResult('dialog_script_selector', answer('9007199254740993'))).toThrow()
    const criteria = scenarioConstraints('dialog_quality_scorer', { criteria: [{ name: 'Greeting' }] })
    const noMatch = '{"criteria_scores":[],"recommendations":"Недостаточно данных"}'
    expect(validateScenarioResult('dialog_quality_scorer', noMatch, criteria)).toBe(noMatch)
    expect(() => validateScenarioResult('dialog_quality_scorer', '{"criteria_scores":[{"criterion_name":"Unknown","met":true,"comment":"Yes"}],"recommendations":"Test"}', criteria)).toThrow()
  })

  it('requires timestamped meeting summaries and generated criteria', () => {
    expect(() => validateScenarioResult('meeting_summarization', 'Plain text')).toThrow()
    const result = '{"call_summary":[{"timestamp":"00:00–00:30","title":"Тема","summary":"Обсудили сроки"}]}'
    expect(validateScenarioResult('meeting_summarization', result)).toBe(result)
    expect(() => validateScenarioResult('dialog_quality_criteria_generator', '{"name":"Script","description":"Test","new_criteria":[]}')).toThrow()
    const existing = scenarioConstraints('dialog_quality_criteria_generator', { existing_criteria: '[{"name":"Greeting","description":"Say hello"}]' })
    const unchanged = '{"name":"Script","description":"Test","new_criteria":[]}'
    expect(validateScenarioResult('dialog_quality_criteria_generator', unchanged, existing)).toBe(unchanged)
    const duplicate = '{"name":"Script","description":"Test","new_criteria":[{"name":"Greeting","description":"Say hello"}]}'
    expect(validateScenarioResult('dialog_quality_criteria_generator', duplicate, existing)).toBe(unchanged)
  })
})
