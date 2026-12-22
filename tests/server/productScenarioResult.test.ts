import { describe, expect, it } from 'vitest'
import { scenarioConstraints, scenarioFieldTypes, validateScenarioResult } from '../../server/utils/productScenarioResult'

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
