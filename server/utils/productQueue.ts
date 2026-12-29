import { createHash, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from './secretCrypto'
import { getPortal, productJobsKey, productSettingsKey, type KeyValue } from './tokenStore'
import { withKeyLock } from './keyLock'
import { checkCallbackUrl } from './spy'
import { completeTextModel, redactProviderSecrets, SettingsError } from './productProvider'
import { emotionMode, resolveAudioModel, resolveSerProvider, resolveTextModel } from './productSettings'
import { Shield } from './privacy/shield'
import { MISSING_USER_COMMAND_MESSAGE, SCENARIO_PROMPTS, scenarioPrompt, type JobFailureReason, type ScenarioPrompt, type SiteStructureRejection, type TextScenario } from '#shared/productScenarios'
import { scenarioConstraints, SiteStructureError, validateScenarioResult } from './productScenarioResult'
import { downloadAudio, downloadRecording, recognizeAudio, transcriptionText, validateMediaUrl } from './productMedia'
import { requireProductLicense } from './productLicense'
import { completeEmotionModel, emotionMessage, emotionPrompt, formatEmotionMessage } from './productEmotions'
import { canSendSer, recognizeSer } from './productSer'
import { recordProductTrace } from './productTrace'
import { prepareCallPack, callTrackFile, mergeCallTracks, validateCallPack, validateCallResults, type RecognizedCallTrack } from './productCall'

type JobState = 'queued' | 'downloading' | 'requesting' | 'callback' | 'delivered' | 'failed'
type ResultBody = { result: string } | { message: string, code: number, api_request_completed: boolean }

interface RequestInput {
  prompt: string
  role: string
  context?: { role: 'user' | 'assistant', content: string }[]
  json: boolean
  maxTokens: number
  callbackUrl: string
  errorCallbackUrl: string
  promptCode?: ScenarioPrompt
  constraints?: ReturnType<typeof scenarioConstraints>
  missingUserCommand?: boolean
  audio?: { url: string, extension: string, mime: string, language: string, detectEmotions?: boolean }
}

interface CallbackInput {
  url: string
  body: ResultBody
}

interface Job {
  id: string
  dedupKey: string
  state: JobState
  createdAt: number
  expiresAt: number
  nextAt: number
  modelAttempts: number
  callbackAttempts: number
  payload?: string
  model?: string
  status?: number
  outcome?: 'success' | 'error'
  scenario?: TextScenario
  promptCode?: ScenarioPrompt
  category?: 'text' | 'audio' | 'call'
  trackCount?: number
  trackFallback?: boolean
  emotionModel?: string
  emotionSource?: 'text' | 'ser'
  emotionStatus?: 'fallback' | 'labeled'
  finishedAt?: number
  totalTokens?: number
  privacyMask?: boolean
  privacyCounts?: Record<string, number>
  failureReason?: JobFailureReason
  siteStructureRejections?: SiteStructureRejection[]
  siteNavigationNormalized?: boolean
}

const MAX_ACTIVE = 32
const MAX_RETAINED = 2048
const MAX_PROMPT_BYTES = 128 * 1024
// Cloud landing block requests measured around 145 KB because they include page context and markers.
const MAX_SITE_HTML_REQUEST_BYTES = 256 * 1024
const MAX_TTL = 86400
const JOURNAL_RETENTION_MS = 7 * 86400_000
const MAX_JOURNAL_ENTRIES = 200

const terminal = (job: Job) => job.state === 'delivered' || job.state === 'failed'
function retainedJobs(jobs: Job[], now: number): Job[] {
  const normalized = jobs.map((job) => {
    if (job.expiresAt > now || terminal(job)) return job
    const expired: Job = { ...job, state: 'failed', outcome: 'error', finishedAt: job.expiresAt }
    delete expired.payload
    return expired
  })
  const expiredHistory = normalized.filter(job => terminal(job) && job.expiresAt <= now
    && (job.finishedAt ?? job.createdAt) > now - JOURNAL_RETENTION_MS).slice(-MAX_JOURNAL_ENTRIES)
  const historyIds = new Set(expiredHistory.map(job => job.id))
  return normalized.filter(job => job.expiresAt > now || historyIds.has(job.id))
}
const open = <T>(blob: string): T => JSON.parse(decryptSecret(blob)) as T
const seal = (value: unknown): string => encryptSecret(JSON.stringify(value))

async function readJobs(kv: KeyValue, memberId: string): Promise<Job[]> {
  const stored = await kv.getItem(productJobsKey(memberId))
  if (stored === null || stored === undefined) return []
  if (!Array.isArray(stored)) throw new Error('Invalid product queue')
  return structuredClone(stored as Job[])
}

function validCallback(raw: unknown, domain: string): string {
  const verdict = checkCallbackUrl(raw, domain)
  if (!verdict.ok || !verdict.samePortal) throw new SettingsError(400, 'Invalid callback URL')
  return verdict.url
}

function readRequest(raw: string, domain: string, category: 'text' | 'audio' | 'call'): { input: RequestInput, ttl: number } {
  const requestBytes = Buffer.byteLength(raw)
  if (requestBytes > (category === 'text' ? MAX_SITE_HTML_REQUEST_BYTES : MAX_PROMPT_BYTES)) throw new SettingsError(413, 'Text request is too large')
  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw)
  } catch {
    throw new SettingsError(400, 'JSON object expected')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SettingsError(400, 'JSON object expected')
  const promptCode = scenarioPrompt(body.payload_raw, body.payload_provider)
  if (requestBytes > MAX_PROMPT_BYTES && promptCode !== 'landing_ai_site_block_html') throw new SettingsError(413, 'Text request is too large')
  const ttl = Number(body.ttl)
  const duration = Number.isInteger(ttl) && ttl > 0 ? Math.min(ttl, MAX_TTL) : category === 'text' ? 300 : 14400
  if (category === 'audio' || category === 'call') {
    if (body.payload_provider !== 'audio' || !body.prompt || typeof body.prompt !== 'object' || Array.isArray(body.prompt)) {
      throw new SettingsError(400, 'Audio prompt required')
    }
    const prompt = body.prompt as Record<string, unknown>
    const fields = prompt.fields && typeof prompt.fields === 'object' ? prompt.fields as Record<string, unknown> : {}
    const markers = body.payload_markers && typeof body.payload_markers === 'object' ? body.payload_markers as Record<string, unknown> : {}
    return {
      input: {
        prompt: '', role: '', json: false, maxTokens: 0,
        callbackUrl: validCallback(body.callbackUrl, domain),
        errorCallbackUrl: validCallback(body.errorCallbackUrl, domain),
        audio: {
          url: validateMediaUrl(prompt.file, domain),
          extension: typeof prompt.fileExtension === 'string' ? prompt.fileExtension : '',
          mime: typeof fields.type === 'string' ? fields.type : typeof markers.type === 'string' ? markers.type : '',
          language: typeof markers.language === 'string' ? markers.language : '',
          detectEmotions: category === 'audio' && markers.detectEmotions === true
        }
      },
      ttl: duration
    }
  }
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) throw new SettingsError(400, 'Prompt is required')
  const format = body.response_format ?? 'default'
  if (!['default', 'text', 'html', 'json', 'json_object'].includes(String(format))) {
    throw new SettingsError(400, 'Unsupported response format')
  }
  const number = Number(body.max_tokens)
  // Cloud mail subject generation supplies the editor content as chat history.
  const context: NonNullable<RequestInput['context']> = []
  if (Array.isArray(body.context)) {
    for (const message of body.context) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) continue
      if ((message.role === 'user' || message.role === 'assistant')
        && typeof message.content === 'string' && message.content.trim()) {
        context.push({ role: message.role, content: message.content })
      }
    }
  }
  const markers = body.payload_markers && typeof body.payload_markers === 'object' && !Array.isArray(body.payload_markers) ? body.payload_markers as Record<string, unknown> : undefined
  const missingUserCommand = body.payload_provider === 'prompt' && body.payload_raw === 'zero_prompt'
    && typeof body.payload_prompt_text === 'string'
    && body.payload_prompt_text.includes('marker.user_message') && body.payload_prompt_text.includes('marker.original_message')
    && body.prompt.includes('Follow the request that is provided in the . Use  as context.')
    && markers !== undefined && Object.hasOwn(markers, 'current_result')
    && [markers.user_message, markers.original_message].every(value => value == null || (typeof value === 'string' && !value.trim()))
  return {
    input: {
      prompt: body.prompt,
      role: typeof body.payload_role === 'string' ? body.payload_role : '',
      context: context.length ? context : undefined,
      json: format === 'json' || format === 'json_object' || Boolean(promptCode && SCENARIO_PROMPTS[promptCode].json),
      maxTokens: Number.isInteger(number) && number > 0 ? Math.min(number, 8192) : 2048,
      callbackUrl: validCallback(body.callbackUrl, domain),
      errorCallbackUrl: validCallback(body.errorCallbackUrl, domain),
      promptCode,
      constraints: scenarioConstraints(promptCode, body.payload_markers, body.prompt),
      missingUserCommand: missingUserCommand || undefined
    },
    ttl: duration
  }
}

/** Only a durable, tenant-scoped queue entry permits returning HTTP 202. */
export async function enqueueProductRequest(kv: KeyValue, memberId: string, raw: string, category: 'text' | 'audio' | 'call', now = Date.now()): Promise<string> {
  let id = ''
  await withKeyLock(productSettingsKey(memberId), async () => {
    const portal = await getPortal(kv, memberId)
    if (!portal) throw new SettingsError(404, 'Portal not installed')
    const { input, ttl } = readRequest(raw, portal.domain, category)
    const dedupKey = createHash('sha256').update(input.callbackUrl).digest('hex')
    const jobs = retainedJobs(await readJobs(kv, memberId), now)
    const existing = jobs.find(job => job.expiresAt > now && job.dedupKey === dedupKey)
    if (existing) {
      id = existing.id
      return
    }
    if (jobs.length >= MAX_RETAINED || jobs.filter(job => !terminal(job)).length >= MAX_ACTIVE) {
      throw new SettingsError(429, 'Text queue full')
    }
    id = randomUUID()
    jobs.push({
      id, dedupKey, state: 'queued', createdAt: now, expiresAt: now + ttl * 1000, nextAt: now,
      modelAttempts: 0, callbackAttempts: 0, payload: seal(input),
      scenario: input.promptCode ? SCENARIO_PROMPTS[input.promptCode].scenario : undefined,
      promptCode: input.promptCode,
      category
    })
    await kv.setItem(productJobsKey(memberId), jobs)
    await recordProductTrace(kv, memberId, id, category, raw).catch(() => {})
  })
  return id
}

export function enqueueTextRequest(kv: KeyValue, memberId: string, raw: string, now = Date.now()): Promise<string> {
  return enqueueProductRequest(kv, memberId, raw, 'text', now)
}

export async function productJobSummary(kv: KeyValue, memberId: string) {
  return retainedJobs(await readJobs(kv, memberId), Date.now()).slice(-MAX_JOURNAL_ENTRIES).reverse().map(job => ({
    id: job.id, state: job.state, createdAt: job.createdAt, model: job.model,
    modelAttempts: job.modelAttempts, callbackAttempts: job.callbackAttempts, status: job.status,
    outcome: job.outcome, scenario: job.scenario, category: job.category ?? 'text', trackCount: job.trackCount, trackFallback: job.trackFallback, finishedAt: job.finishedAt, totalTokens: job.totalTokens,
    emotionModel: job.emotionModel, emotionSource: job.emotionSource, emotionStatus: job.emotionStatus,
    privacyMask: job.privacyMask, privacyCounts: job.privacyCounts, failureReason: job.failureReason, promptCode: job.promptCode,
    siteStructureRejections: job.siteStructureRejections, siteNavigationNormalized: job.siteNavigationNormalized
  }))
}

async function updateJob(kv: KeyValue, memberId: string, id: string, change: (job: Job) => void): Promise<boolean> {
  let saved = false
  await withKeyLock(productSettingsKey(memberId), async () => {
    if (!await getPortal(kv, memberId)) return
    const jobs = await readJobs(kv, memberId)
    const job = jobs.find(item => item.id === id)
    if (!job || job.expiresAt <= Date.now()) return
    change(job)
    await kv.setItem(productJobsKey(memberId), jobs)
    saved = true
  })
  return saved
}

async function nextJob(kv: KeyValue, memberId: string, now: number): Promise<Job | undefined> {
  let next: Job | undefined
  await withKeyLock(productSettingsKey(memberId), async () => {
    if (!await getPortal(kv, memberId)) return
    const jobs = await readJobs(kv, memberId)
    const retained = retainedJobs(jobs, now)
    if (retained.length !== jobs.length || retained.some((job, index) => job !== jobs[index])) {
      if (retained.length) await kv.setItem(productJobsKey(memberId), retained)
      else await kv.removeItem(productJobsKey(memberId))
    }
    next = retained.find(job => !terminal(job) && job.nextAt <= now)
  })
  return next
}

const failure = (input: RequestInput, providerCalled = false): CallbackInput => ({
  url: input.errorCallbackUrl,
  body: { message: 'AI Connect: не удалось получить ответ модели', code: 503, api_request_completed: providerCalled }
})

function prepareCallback(job: Job, result: CallbackInput): void {
  job.state = 'callback'
  job.outcome = 'result' in result.body ? 'success' : 'error'
  job.payload = seal(result)
  job.nextAt = Date.now()
}

/** Process one portal serially. Restarted provider calls are never silently charged twice. */
export async function processTextJob(kv: KeyValue, memberId: string, send = fetch, now = Date.now()): Promise<void> {
  await withKeyLock(`productWorker:${memberId}`, async () => {
    const portal = await getPortal(kv, memberId)
    if (!portal) return
    const job = await nextJob(kv, memberId, now)
    if (!job) return
    if (job.state === 'queued' || job.state === 'downloading' || job.state === 'requesting') {
      const input = open<RequestInput>(job.payload!)
      if (job.state === 'requesting') {
        await updateJob(kv, memberId, job.id, item => prepareCallback(item, failure(input, true)))
        return
      }
      let callback = failure(input)
      let totalTokens: number | undefined
      let emotionLabeled = false
      let failureReason: JobFailureReason | undefined
      const siteStructureRejections: SiteStructureRejection[] = []
      try {
        await requireProductLicense(kv, memberId)
        if (input.missingUserCommand) {
          await updateJob(kv, memberId, job.id, (item) => {
            item.failureReason = 'missingUserCommand'
            prepareCallback(item, { url: input.errorCallbackUrl, body: { message: MISSING_USER_COMMAND_MESSAGE, code: 422, api_request_completed: false } })
          })
          return
        }
        if (input.audio) {
          if (!await updateJob(kv, memberId, job.id, (item) => {
            item.state = 'downloading'
          })) return
          const model = await resolveAudioModel(kv, memberId)
          if (job.category === 'call') {
            const recording = await downloadRecording(input.audio.url, portal.domain, true, send, job.expiresAt)
            const pack = prepareCallPack(recording.bytes, input.audio.extension, input.audio.mime || recording.mime)
            validateCallPack(pack)
            const recognized: RecognizedCallTrack[] = []
            for (const track of pack.tracks) {
              const file = callTrackFile(pack, track)
              if (!await updateJob(kv, memberId, job.id, (item) => {
                item.state = 'requesting'
                item.modelAttempts++
                item.model = model.model
                item.trackCount = pack.tracks.length
                item.trackFallback = pack.fallback
              })) return
              callback = failure(input, true)
              const result = await recognizeAudio(model.baseUrl, model.key, model.model, file, input.audio.language, send, job.expiresAt)
              if (result) {
                const item = { track, result }
                validateCallResults([...recognized, item])
                recognized.push(item)
              }
            }
            callback = { url: input.callbackUrl, body: { result: mergeCallTracks(recognized) } }
          } else {
            const file = await downloadAudio(input.audio.url, portal.domain, input.audio.extension, input.audio.mime, send, job.expiresAt)
            if (!await updateJob(kv, memberId, job.id, (item) => {
              item.state = 'requesting'
              item.modelAttempts++
              item.model = model.model
            })) return
            callback = failure(input, true)
            const recognized = await recognizeAudio(model.baseUrl, model.key, model.model, file, input.audio.language, send, job.expiresAt)
            const answer = transcriptionText(recognized)
            callback = { url: input.callbackUrl, body: { result: answer } }
            if (job.category === 'audio' && input.audio.detectEmotions === true) {
              // Persist the paid ASR result first. An interruption during analysis still delivers it.
              if (!await updateJob(kv, memberId, job.id, (item) => {
                item.emotionStatus = 'fallback'
                prepareCallback(item, callback)
              })) return

              try {
                const mode = await emotionMode(kv, memberId)
                if (mode === 'ser') {
                  const provider = await resolveSerProvider(kv, memberId)
                  const budget = Math.min(5000, job.expiresAt - Date.now() - 11_000)
                  if (budget > 0 && canSendSer(file, recognized?.duration)) {
                    if (!await updateJob(kv, memberId, job.id, (item) => {
                      item.modelAttempts++
                      item.emotionSource = 'ser'
                      item.emotionModel = provider.model
                    })) return

                    const result = await recognizeSer(provider.baseUrl, provider.key, provider.model, file, recognized?.duration,
                      Math.min(budget, job.expiresAt - Date.now() - 11_000), send)
                    if (result) {
                      callback = { url: input.callbackUrl, body: { result: formatEmotionMessage(answer, [result.label], input.audio.language) } }
                      emotionLabeled = true
                    }
                  }
                } else if (mode === 'text') {
                  const textModel = await resolveTextModel(kv, memberId)
                  if (job.expiresAt - Date.now() <= 11_000) throw new SettingsError(408, 'Emotion analysis deadline')
                  const shield = textModel.privacyMask ? new Shield() : null
                  const transcript = Array.from(answer).slice(0, 6000).join('')
                  const messages = [
                    { role: 'system', content: emotionPrompt },
                    { role: 'user', content: transcript }
                  ]
                  const masked = shield ? shield.mask(messages) : messages
                  if (!await updateJob(kv, memberId, job.id, (item) => {
                    item.modelAttempts++
                    item.emotionSource = 'text'
                    item.emotionModel = textModel.model
                    item.privacyMask = textModel.privacyMask
                    item.privacyCounts = shield?.stats()
                  })) return

                  const budget = Math.min(30_000, job.expiresAt - Date.now() - 11_000)
                  if (budget <= 0) throw new SettingsError(408, 'Emotion analysis deadline')
                  const signal = AbortSignal.timeout(budget)
                  const result = await completeEmotionModel({
                    kind: textModel.provider, baseUrl: textModel.baseUrl, key: textModel.key, model: textModel.model,
                    messages: masked, maxTokens: 128, json: true
                  }, (url, init) => send(url, { ...init, signal }), (tokens) => { totalTokens = (totalTokens ?? 0) + tokens }, async () => {
                    if (signal.aborted || job.expiresAt - Date.now() <= 11_000) return false
                    const saved = await updateJob(kv, memberId, job.id, (item) => {
                      item.modelAttempts++
                    })
                    return saved && !signal.aborted && job.expiresAt - Date.now() > 11_000
                  })
                  const labeled = emotionMessage(answer, result, input.audio.language)
                  if (labeled !== answer) {
                    callback = { url: input.callbackUrl, body: { result: labeled } }
                    emotionLabeled = true
                  }
                }
              } catch { /* ASR is already saved; analysis errors do not fail transcription. */ }
            }
          }
        } else {
          const model = await resolveTextModel(kv, memberId, job.scenario)
          const shield = model.privacyMask ? new Shield() : null
          const originalMessages = [
            ...(input.role ? [{ role: 'system', content: input.role }] : []),
            ...(input.context ?? []),
            { role: 'user', content: input.prompt }
          ]
          const messages = shield ? shield.mask(originalMessages) : originalMessages
          if (!await updateJob(kv, memberId, job.id, (item) => {
            item.state = 'requesting'
            item.modelAttempts++
            item.model = model.model
            item.privacyMask = model.privacyMask
            item.privacyCounts = shield?.stats()
          })) return
          callback = failure(input, true)
          const answer = await completeTextModel({
            kind: model.provider, model: model.model, key: model.key, baseUrl: model.baseUrl,
            messages, maxTokens: input.maxTokens, json: input.json
          }, send, (tokens) => { totalTokens = (totalTokens ?? 0) + tokens })
          const restored = redactProviderSecrets(shield ? shield.restore(answer) : answer, model.key, model.provider === 'custom' ? model.baseUrl : '', input.json)
          let result: string
          try {
            result = validateScenarioResult(input.promptCode, restored, input.constraints)
          } catch (error) {
            if (error instanceof SiteStructureError) siteStructureRejections.push({ attempt: job.modelAttempts + 1, violation: error.violation })
            throw error
          }
          callback = { url: input.callbackUrl, body: { result } }
        }
      } catch (error) {
        if (error instanceof SettingsError) {
          if (/^Provider HTTP \d{3}$/.test(error.message)) failureReason = 'providerHttp'
          else if (error.message === 'Provider returned an incomplete answer') failureReason = 'incompleteAnswer'
          else if (error.message === 'Provider returned invalid JSON' || error.message === 'Invalid scenario JSON') failureReason = 'invalidJson'
          else if (error.message === 'Invalid scenario result') failureReason = 'invalidScenarioResult'
        }
        if (error instanceof SettingsError && error.status === 403 && error.message === 'Активируйте лицензию AI Connect в настройках.') {
          callback = { url: input.errorCallbackUrl, body: { message: error.message, code: 403, api_request_completed: false } }
        }
        if (error instanceof SettingsError && error.status === 429 && job.modelAttempts < 1 && job.category !== 'call') {
          await updateJob(kv, memberId, job.id, (item) => {
            item.state = 'queued'
            item.nextAt = now + 5000
          })
          return
        }
      }
      const saved = await updateJob(kv, memberId, job.id, (item) => {
        if (totalTokens !== undefined) item.totalTokens = totalTokens
        if (emotionLabeled) item.emotionStatus = 'labeled'
        if (failureReason) item.failureReason = failureReason
        if (siteStructureRejections.length) item.siteStructureRejections = siteStructureRejections
        prepareCallback(item, callback)
      })
      if (saved && job.category === 'audio' && input.audio?.detectEmotions === true && 'result' in callback.body) {
        await deliverCallback(kv, memberId, job.id, portal.domain, callback, send, Date.now(), job.expiresAt)
      }
      return
    }

    await deliverCallback(kv, memberId, job.id, portal.domain, open<CallbackInput>(job.payload!), send, now, job.emotionStatus ? job.expiresAt : undefined)
  })
}

async function deliverCallback(kv: KeyValue, memberId: string, id: string, domain: string, callback: CallbackInput, send: typeof fetch, now: number, deadline?: number): Promise<void> {
  let status = 0
  try {
    const url = validCallback(callback.url, domain)
    const budget = deadline === undefined ? 10_000 : Math.min(10_000, deadline - Date.now())
    if (budget <= 0) return
    const response = await send(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(budget),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(callback.body)
    })
    status = response.status
    await response.body?.cancel().catch(() => {})
  } catch { /* retryable network failure */ }
  await updateJob(kv, memberId, id, (item) => {
    item.callbackAttempts++
    item.status = status
    if (status >= 200 && status < 300) item.state = 'delivered'
    else if (item.callbackAttempts >= 3 || (status >= 400 && status < 500 && status !== 429)) item.state = 'failed'
    else item.nextAt = now + 5000 * item.callbackAttempts
    if (terminal(item)) {
      item.finishedAt = Date.now()
      delete item.payload
    }
  })
}
