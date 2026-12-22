import { crc32, inflateRawSync } from 'node:zlib'
import { checkedAudioFile, MAX_AUDIO_BYTES, type AudioFile, type RecognitionResult } from './productMedia'
import { SettingsError } from './productProvider'

const MAX_ENTRIES = 1000
const MAX_TRACKS = 50
const MAX_TOTAL = MAX_AUDIO_BYTES * 4
const MAX_RESULT_BYTES = 2 * 1024 * 1024
const MAX_SEGMENTS = 5000
const EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'webm', 'm4a', 'mp4', 'mka', 'mkv', 'flac', 'aac'])

interface ZipEntry {
  name: string
  offset: number
  start: number
  packed: number
  size: number
  crc: number
  method: number
}

interface Track {
  userId: number
  offset: number
  extension: string
  entry?: ZipEntry
}

interface CallPack {
  bytes: Uint8Array<ArrayBuffer>
  tracks: Track[]
  fallback: boolean
  mime: string
}

const invalid = () => new SettingsError(400, 'Invalid recording package')

/** Read ZIP central and local headers without extracting anything onto disk. */
function zipEntries(zip: Buffer): ZipEntry[] {
  let end = -1
  for (let pos = zip.length - 22; pos >= Math.max(0, zip.length - 65557); pos--) {
    if (zip.readUInt32LE(pos) === 0x06054b50 && pos + 22 + zip.readUInt16LE(pos + 20) === zip.length) {
      end = pos
      break
    }
  }
  if (end < 0 || zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6)) throw invalid()
  const count = zip.readUInt16LE(end + 10)
  const central = zip.readUInt32LE(end + 16)
  if (!count || count > MAX_ENTRIES || count !== zip.readUInt16LE(end + 8)
    || central + zip.readUInt32LE(end + 12) !== end) throw invalid()
  const entries: ZipEntry[] = []
  const names = new Set<string>()
  let pos = central
  for (let index = 0; index < count; index++) {
    if (pos + 46 > end || zip.readUInt32LE(pos) !== 0x02014b50) throw invalid()
    const flags = zip.readUInt16LE(pos + 8)
    const method = zip.readUInt16LE(pos + 10)
    const crc = zip.readUInt32LE(pos + 16)
    const packed = zip.readUInt32LE(pos + 20)
    const size = zip.readUInt32LE(pos + 24)
    const nameLength = zip.readUInt16LE(pos + 28)
    const next = pos + 46 + nameLength + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32)
    const offset = zip.readUInt32LE(pos + 42)
    if (!nameLength || next > end || flags & 1 || ![0, 8].includes(method) || zip.readUInt16LE(pos + 34)
      || offset + 30 > central || zip.readUInt32LE(offset) !== 0x04034b50) throw invalid()
    const nameBytes = zip.subarray(pos + 46, pos + 46 + nameLength)
    const name = nameBytes.toString('utf8')
    if (names.has(name) || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || name.includes('\u0000')) throw invalid()
    names.add(name)
    const localNameLength = zip.readUInt16LE(offset + 26)
    const start = offset + 30 + localNameLength + zip.readUInt16LE(offset + 28)
    if (zip.readUInt16LE(offset + 6) !== flags || zip.readUInt16LE(offset + 8) !== method || localNameLength !== nameLength
      || !zip.subarray(offset + 30, offset + 30 + localNameLength).equals(nameBytes)
      || start + packed > central || (method === 0 && packed !== size)) throw invalid()
    entries.push({ name, offset, start, packed, size, crc, method })
    pos = next
  }
  if (pos !== end) throw invalid()
  let previousEnd = 0
  for (const entry of [...entries].sort((left, right) => left.offset - right.offset)) {
    if (entry.offset < previousEnd) throw invalid()
    previousEnd = entry.start + entry.packed
  }
  return entries
}

function extract(zip: Buffer, entry: ZipEntry, limit: number): Uint8Array<ArrayBuffer> {
  if (entry.size > limit) throw invalid()
  const packed = zip.subarray(entry.start, entry.start + entry.packed)
  const data = entry.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: entry.size + 1 })
  if (data.length !== entry.size || crc32(data) !== entry.crc) throw invalid()
  return Uint8Array.from(data)
}

function userId(value: unknown): number {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^[1-9]\d{0,9}$/.test(String(value))) return 0
  return Number(value)
}

function timeline(zip: Buffer, entries: ZipEntry[]): Map<string, { userId: number, offset: number }> {
  const result = new Map<string, { userId: number, offset: number }>()
  const manifests = entries.filter(entry => /^metadata-\d+\.json$/.test(entry.name))
  if (manifests.length !== 1 || manifests[0]!.size > 65536) return result
  try {
    const data = JSON.parse(Buffer.from(extract(zip, manifests[0]!, 65536)).toString('utf8'))
    const origin = data?.recorderCreated?.timestamp
    const events = data?.timeline
    if (!Number.isSafeInteger(origin) || origin < 1 || !Array.isArray(events) || events.length > MAX_ENTRIES) return result
    for (const event of events) {
      if (event?.type !== 'voiceEvent') continue
      const id = userId(event.userID)
      if (typeof event.fileName !== 'string' || !event.fileName || result.has(event.fileName)
        || !id || !Number.isSafeInteger(event.startTime) || event.startTime < origin) return new Map()
      result.set(event.fileName, { userId: id, offset: (event.startTime - origin) / 1000 })
    }
  } catch {
    return new Map()
  }
  return result
}

function bufferOf(bytes: Uint8Array<ArrayBuffer>): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Bitrix24 record pack V2 (metadata timeline) or legacy participant filenames. */
export function prepareCallPack(bytes: Uint8Array<ArrayBuffer>, extension: string, mime: string): CallPack {
  if (!bytes.length || bytes.byteLength > MAX_AUDIO_BYTES) throw invalid()
  const zip = bufferOf(bytes)
  if (zip.length < 4 || zip.readUInt32LE(0) !== 0x04034b50) {
    const checked = checkedAudioFile(bytes, extension || (mime ? '' : 'mp3'), mime)
    return { bytes, tracks: [{ userId: 0, offset: 0, extension: checked.extension }], fallback: false, mime: checked.mime }
  }
  const entries = zipEntries(zip)
  const offsets = timeline(zip, entries)
  let tracks: Track[] = []
  let total = 0
  for (const entry of entries) {
    const ext = entry.name.split('.').pop()?.toLowerCase() ?? ''
    if (!EXTENSIONS.has(ext) || !entry.size) continue
    total += entry.size
    if (tracks.length >= MAX_TRACKS || entry.size > MAX_AUDIO_BYTES || total > MAX_TOTAL) throw invalid()
    const participant = offsets.get(entry.name)
    const id = userId(/(?:user|uid|id)[_-]?(\d{1,10})/i.exec(entry.name.split('/').pop() ?? '')?.[1])
    tracks.push({ userId: participant?.userId ?? id, offset: participant?.offset ?? 0, extension: ext, entry })
  }
  if (!tracks.length) throw invalid()
  const fallback = tracks.length > 1 && tracks.some(track => !track.userId)
  if (fallback) {
    tracks.sort((a, b) => (b.entry?.size ?? 0) - (a.entry?.size ?? 0))
    tracks = [{ ...tracks[0]!, userId: 0 }]
  }
  return { bytes, tracks, fallback, mime }
}

export function callTrackFile(pack: CallPack, track: Track): AudioFile {
  const bytes = track.entry ? extract(bufferOf(pack.bytes), track.entry, MAX_AUDIO_BYTES) : pack.bytes
  return checkedAudioFile(bytes, track.extension, track.entry ? '' : pack.mime)
}

/** Check every selected entry before the first ASR attempt, one track at a time. */
export function validateCallPack(pack: CallPack): void {
  for (const track of pack.tracks) callTrackFile(pack, track)
}

function clock(seconds: number): string {
  const value = Math.floor(Math.max(0, seconds))
  const s = String(value % 60).padStart(2, '0')
  const m = String(Math.floor(value / 60) % 60).padStart(2, '0')
  return value < 3600 ? `${m}:${s}` : `${Math.floor(value / 3600)}:${m}:${s}`
}

export type RecognizedCallTrack = { track: Track, result: RecognitionResult }

export function validateCallResults(recognized: RecognizedCallTrack[]): void {
  let bytes = 0
  let segments = 0
  for (const { result } of recognized) {
    bytes += Buffer.byteLength(result.text) + Buffer.byteLength(result.language ?? '')
    segments += Math.max(1, result.segments.length)
    for (const segment of result.segments) bytes += Buffer.byteLength(segment.text) + 120
  }
  if (bytes > MAX_RESULT_BYTES || segments > MAX_SEGMENTS) throw new SettingsError(413, 'Call transcription exceeds result limit')
}

export function mergeCallTracks(recognized: RecognizedCallTrack[]): string {
  validateCallResults(recognized)
  const codes: Record<string, string> = { russian: 'ru', english: 'en', belarusian: 'be', ukrainian: 'uk', german: 'de', french: 'fr', spanish: 'es', polish: 'pl', kazakh: 'kk', italian: 'it' }
  let language = ''
  const rows: { at: number, row: { user_id: number, start_time_formatted: string, end_time_formatted: string, text: string } }[] = []
  for (const { track, result } of recognized) {
    const value = result.language?.toLowerCase() ?? ''
    language ||= codes[value] ?? (/^[a-z]{2}$/.test(value) ? value : '')
    const segments = result.segments.length ? result.segments : [{ text: result.text, start: 0, end: result.duration ?? 0 }]
    for (const segment of segments) {
      if (!segment.text.trim()) continue
      const start = track.offset + segment.start
      const end = track.offset + segment.end
      rows.push({ at: start, row: { user_id: track.userId, start_time_formatted: clock(start), end_time_formatted: clock(end), text: segment.text } })
    }
  }
  rows.sort((a, b) => a.at - b.at)
  const result = JSON.stringify({ transcriptions: rows.map(item => item.row), ...(language ? { language } : {}) })
  if (Buffer.byteLength(result) > MAX_RESULT_BYTES) throw new SettingsError(413, 'Call transcription exceeds result limit')
  return result
}
