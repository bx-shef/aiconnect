import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { callTrackFile, mergeCallTracks, prepareCallPack, validateCallPack, validateCallResults } from '../../server/utils/productCall'

const wav = Buffer.from('524946460000000057415645', 'hex')

function zip(entries: { name: string, data: Buffer, size?: number }[]): Uint8Array<ArrayBuffer> {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const compressed = deflateRawSync(entry.data)
    const crc = crc32(entry.data)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(8, 8)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(entry.size ?? entry.data.length, 22)
    header.writeUInt16LE(name.length, 26)
    local.push(header, name, compressed)
    const directory = Buffer.alloc(46)
    directory.writeUInt32LE(0x02014b50)
    directory.writeUInt16LE(20, 4)
    directory.writeUInt16LE(20, 6)
    directory.writeUInt16LE(8, 10)
    directory.writeUInt32LE(crc, 16)
    directory.writeUInt32LE(compressed.length, 20)
    directory.writeUInt32LE(entry.size ?? entry.data.length, 24)
    directory.writeUInt16LE(name.length, 28)
    directory.writeUInt32LE(offset, 42)
    central.push(directory, name)
    offset += header.length + name.length + compressed.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(Buffer.concat(central).length, 12)
  end.writeUInt32LE(offset, 16)
  return Uint8Array.from(Buffer.concat([...local, ...central, end]))
}

describe('Bitrix24 call recording package', () => {
  it('uses metadata participant IDs and offsets and merges actual ASR segments in order', () => {
    const metadata = Buffer.from(JSON.stringify({
      recorderCreated: { timestamp: 1000 },
      timeline: [
        { type: 'voiceEvent', fileName: 'chunk-a.wav', userID: 5, startTime: 3000 },
        { type: 'voiceEvent', fileName: 'chunk-b.wav', userID: 7, startTime: 1000 }
      ]
    }))
    const pack = prepareCallPack(zip([
      { name: 'metadata-1.json', data: metadata }, { name: 'chunk-a.wav', data: wav }, { name: 'chunk-b.wav', data: wav }
    ]), '', 'application/zip')
    expect(pack.tracks.map(({ userId, offset }) => ({ userId, offset }))).toEqual([{ userId: 5, offset: 2 }, { userId: 7, offset: 0 }])
    expect(Buffer.from(callTrackFile(pack, pack.tracks[0]!).bytes)).toEqual(wav)
    const merged = JSON.parse(mergeCallTracks(pack.tracks.map(track => ({
      track, result: { text: 'sample', language: 'english', segments: [{ text: 'sample', start: 0, end: 1 }] }
    }))))
    expect(merged).toEqual({
      transcriptions: [
        { user_id: 7, start_time_formatted: '00:00', end_time_formatted: '00:01', text: 'sample' },
        { user_id: 5, start_time_formatted: '00:02', end_time_formatted: '00:03', text: 'sample' }
      ],
      language: 'en'
    })
  })

  it('falls back to one unattributed track when the layout is unknown', () => {
    const pack = prepareCallPack(zip([{ name: 'user_5.wav', data: wav }, { name: 'unknown.wav', data: wav }]), '', 'application/zip')
    expect(pack.fallback).toBe(true)
    expect(pack.tracks).toHaveLength(1)
    expect(pack.tracks[0]?.userId).toBe(0)
  })

  it('preserves a known timestamp offset when the larger track is chosen as fallback', () => {
    const metadata = Buffer.from(JSON.stringify({
      recorderCreated: { timestamp: 1000 },
      timeline: [{ type: 'voiceEvent', fileName: 'known.wav', userID: 5, startTime: 6000 }]
    }))
    const pack = prepareCallPack(zip([
      { name: 'metadata-1.json', data: metadata }, { name: 'known.wav', data: Buffer.concat([wav, Buffer.alloc(10)]) }, { name: 'unknown.wav', data: wav }
    ]), '', '')
    expect(pack.tracks[0]).toMatchObject({ userId: 0, offset: 5 })
  })

  it('rejects duplicate names, traversal, oversize and damaged archive entries', () => {
    expect(() => prepareCallPack(zip([{ name: 'user_5.wav', data: wav }, { name: 'user_5.wav', data: wav }]), '', '')).toThrow()
    expect(() => prepareCallPack(zip([{ name: '../user_5.wav', data: wav }]), '', '')).toThrow()
    expect(() => prepareCallPack(zip([{ name: 'user_5.wav', data: wav, size: 26 * 1024 * 1024 }]), '', '')).toThrow()
    const damaged = prepareCallPack(zip([{ name: 'user_5.wav', data: wav, size: wav.length + 1 }]), '', '')
    expect(() => callTrackFile(damaged, damaged.tracks[0]!)).toThrow()
    const mixed = prepareCallPack(zip([{ name: 'user_5.wav', data: wav }, { name: 'user_6.wav', data: wav, size: wav.length + 1 }]), '', '')
    expect(() => validateCallPack(mixed)).toThrow()
  })

  it('bounds the combined transcription size and segment counts', () => {
    const track = { userId: 1, offset: 0, extension: 'wav' }
    const result = { text: 'x'.repeat(1024 * 1024), segments: [] }
    expect(() => validateCallResults([{ track, result }, { track, result }, { track, result }])).toThrow()
    expect(() => validateCallResults([{ track, result: { text: 'test', segments: [], language: 'x'.repeat(3 * 1024 * 1024) } }])).toThrow()
    const segment = { text: 'word', start: 0, end: 1 }
    expect(() => validateCallResults([{ track, result: { text: '', segments: Array.from({ length: 5001 }, () => segment) } }])).toThrow()
  })
})
