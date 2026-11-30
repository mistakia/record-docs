/**
 * Generate canonical envelope round-trip vectors for spec §2.2.
 *
 * Covers wire-format claim sections: §2.2, §2.4, §2.6.
 *
 * The track envelope:
 *   1. Construct a canonical payload object per the §2.4 shape.
 *   2. dag-cbor encode the payload.
 *   3. sha3-512 → CIDv1 (dag-cbor codec) → base58btc → content CID.
 *   4. Assemble the envelope object per §2.2: {id, timestamp, v:1, type, content}.
 *   5. Round-trip: decode(encode(payload)) deep-equals payload.
 * And the inline About record (§2.6), its dag-cbor bytes and operation key.
 *
 * The test-only private key from F0 is reused so the writer identity in
 * derived addresses is reproducible across fixtures.
 */

import { encode, decode, code as dagCborCode } from '@ipld/dag-cbor'
import { sha3_512 } from '@noble/hashes/sha3.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { create as digestCreate } from 'multiformats/hashes/digest'
import { base58btc } from 'multiformats/bases/base58'
import { write_vector_file } from './write-vector-file.mjs'

const SHA3_512_CODE = 0x14

function contentCID(payload) {
  const cbor = encode(payload)
  const digest = sha3_512(cbor)
  const mh = digestCreate(SHA3_512_CODE, digest)
  const cid = CID.createV1(dagCborCode, mh)
  return { cbor, cid: cid.toString(base58btc) }
}

function deepEqual(a, b) {
  return JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort())
}

const FIXED_TIMESTAMP = 1611272666695

// Deterministic stand-ins for content the spec doesn't otherwise pin.
const FIXED_AUDIO_CID =
  'zBwWX5GSt1YAYJYortZ4HSkWHD2JsDLjMmo5piYyZfgPqYiNMDEdPGcGLxjmt6nhmPApErDew6eVBdGECYtF6W73kZ1dk'
const FIXED_FP = 'AQADtEmSaImSJI+jiyiOI4+jHE+iJI/jHE+iJ4+jHE+iJ4+jHE+iJ4+jHA'

// --- Track payload (§2.4.1) ---
const trackPayload = {
  hash: FIXED_AUDIO_CID,
  size: 4321987,
  tags: {
    acoustid_fingerprint: FIXED_FP,
    title: 'Vector Track',
    artist: 'Test Vector',
    artists: ['Test Vector'],
    album: 'Spec Fixtures',
    genre: ['ambient']
  },
  audio: {
    codec: 'FLAC',
    bitrate: 1024000,
    duration: 270.5,
    lossless: true,
    container: 'FLAC',
    sampleRate: 44100,
    numberOfSamples: 11923050,
    numberOfChannels: 2
  },
  artwork: [],
  resolver: []
}
const trackId = bytesToHex(sha256(new TextEncoder().encode(FIXED_FP)))

// --- About record (§2.6), inline: no envelope, no content CID ---
const aboutRecord = { type: 'about', v: 1, timestamp: FIXED_TIMESTAMP, name: 'Spec Fixtures Library' }
const aboutKey = bytesToHex(sha256(new TextEncoder().encode('about')))

const cases = [
  { type: 'track', id: trackId, id_source: FIXED_FP, payload: trackPayload }
]

console.log('=== §2.2 Envelope Vectors ===\n')
let allPass = true
const vector_cases = []

for (const c of cases) {
  const { cbor, cid } = contentCID(c.payload)
  const envelope = {
    id: c.id,
    timestamp: FIXED_TIMESTAMP,
    v: 1,
    type: c.type,
    content: cid
  }
  // Round-trip invariant: decode(encode(payload)) deep-equals payload.
  const decoded = decode(cbor)
  const rt = deepEqual(decoded, c.payload)
  // Envelope-itself round-trip too.
  const envCbor = encode(envelope)
  const envDecoded = decode(envCbor)
  const envRt = deepEqual(envDecoded, envelope)

  console.log(`--- ${c.type} ---`)
  console.log('  payload dag-cbor bytes: ' + cbor.length)
  console.log('  payload dag-cbor (hex prefix 32B): ' + bytesToHex(cbor.slice(0, 32)) + '...')
  console.log('  content CID: ' + cid)
  console.log('  envelope.id: ' + c.id)
  console.log('  envelope dag-cbor bytes: ' + envCbor.length)
  console.log('  payload round-trip: ' + (rt ? 'PASS' : 'FAIL'))
  console.log('  envelope round-trip: ' + (envRt ? 'PASS' : 'FAIL'))
  console.log()
  if (!rt || !envRt) allPass = false
  vector_cases.push({
    name: c.type,
    inputs: { type: c.type, id_source: c.id_source, timestamp: FIXED_TIMESTAMP, payload: c.payload },
    expected: { payload_cbor_hex: bytesToHex(cbor), content_cid: cid, envelope_id: c.id, envelope_cbor_hex: bytesToHex(envCbor) }
  })
}

// The About record, and a manual cross-check against RFC 8949 deterministic
// encoding: map keys sort by length then bytewise, so "v" (1) leads, then
// "name" and "type" (4), then "timestamp" (9). Expected leading bytes:
// a4 (map of 4) 61 76 ("v").
const aboutCbor = encode(aboutRecord)
const aboutRt = deepEqual(decode(aboutCbor), aboutRecord)
const expectedLead = 'a46176'
const actualLead = bytesToHex(aboutCbor.slice(0, 3))
const canonicalCheck = actualLead === expectedLead
console.log('--- about record (inline) ---')
console.log('  record dag-cbor bytes: ' + aboutCbor.length)
console.log('  operation key: ' + aboutKey)
console.log('  record round-trip: ' + (aboutRt ? 'PASS' : 'FAIL'))
console.log('  canonical order, expected leading bytes ' + expectedLead + ', actual ' + actualLead + ': ' + (canonicalCheck ? 'PASS' : 'FAIL'))
if (!aboutRt || !canonicalCheck) allPass = false
vector_cases.push({
  name: 'about',
  inputs: { record: aboutRecord },
  expected: { record_cbor_hex: bytesToHex(aboutCbor), operation_key: aboutKey }
})
// --- §2.4.1 / §2.4.2 track content validation, §2.8.3 payload size bound ---
//
// Each validation case is the track payload above with one change, given as
// its dag-cbor bytes (two changes put a dag-cbor link where a CID string
// belongs, which JSON cannot carry). A receiver decodes and validates it.

const without = (object, field) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== field))
const isCidString = (value) => {
  if (typeof value !== 'string' || !value.startsWith('z')) return false
  try { CID.parse(value, base58btc); return true } catch { return false }
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array)
const validTrackContent = (content) => {
  if (!isObject(content)) return false
  if (!isCidString(content.hash) || typeof content.size !== 'number') return false
  if (!isObject(content.tags) || typeof content.tags.acoustid_fingerprint !== 'string') return false
  if (!isObject(content.audio)) return false
  if (!Array.isArray(content.artwork) || !content.artwork.every(isCidString)) return false
  if (!Array.isArray(content.resolver)) return false
  const pointers = new Set()
  for (const entry of content.resolver) {
    if (!isObject(entry) || typeof entry.extractor !== 'string' || typeof entry.id !== 'string' || 'url' in entry) return false
    const pointer = JSON.stringify([entry.extractor, entry.id])
    if (pointers.has(pointer)) return false
    pointers.add(pointer)
  }
  return true
}
const audioLink = CID.parse(FIXED_AUDIO_CID, base58btc)
const contentCases = [
  ...['hash', 'size', 'tags', 'audio', 'artwork', 'resolver'].map((field) =>
    [`track-content-missing-${field}`, `the ${field} field removed`, without(trackPayload, field)]),
  ['track-content-missing-fingerprint', 'tags.acoustid_fingerprint removed', { ...trackPayload, tags: without(trackPayload.tags, 'acoustid_fingerprint') }],
  ['track-content-artwork-null', 'artwork null', { ...trackPayload, artwork: null }],
  ['track-content-hash-is-link', 'hash a dag-cbor link (tag 42), not a CID string', { ...trackPayload, hash: audioLink }],
  ['track-content-artwork-is-link', 'artwork holding a dag-cbor link, not a CID string', { ...trackPayload, artwork: [audioLink] }],
  ['track-content-hash-base32', 'hash the same CID in base32', { ...trackPayload, hash: audioLink.toString() }],
  ['resolver-streaming-url', 'a resolver entry carrying a streaming url', { ...trackPayload, resolver: [{ extractor: 'youtube', id: 'abc', url: 'https://cdn.example/stream?sig=1' }] }],
  ['resolver-duplicate-source-pointer', 'two resolver entries with one (extractor, id)', { ...trackPayload, resolver: [{ extractor: 'youtube', id: 'abc', fulltitle: 'one' }, { extractor: 'youtube', id: 'abc', fulltitle: 'two' }] }],
  ['resolver-distinct-source-pointers', 'two resolver entries sharing an id under different extractors', { ...trackPayload, resolver: [{ extractor: 'youtube', id: 'abc' }, { extractor: 'bandcamp', id: 'abc' }] }]
]
const expectedValid = new Map([['resolver-distinct-source-pointers', true]])
console.log('--- track content validation ---')
for (const [name, , content] of contentCases) {
  const want = expectedValid.get(name) ?? false
  const got = validTrackContent(decode(encode(content)))
  console.log('  ' + (got === want ? 'PASS' : 'FAIL') + `: ${name} is ${want ? '' : 'not '}valid`)
  if (got !== want) allPass = false
}
const trackValid = validTrackContent(trackPayload)
console.log('  ' + (trackValid ? 'PASS' : 'FAIL') + ': the track payload is valid')
if (!trackValid) allPass = false

// §2.8.3: a payload over 1 MiB of dag-cbor is rejected. The payload is
// {blob: "x" repeated blob_length}; the case gives the length, not the bytes.
const PAYLOAD_BOUND = 1024 * 1024
const blobPayloadLength = (n) => encode({ blob: 'x'.repeat(n) }).length
const sizeCases = [
  ['payload-under-1-mib', PAYLOAD_BOUND - 64],
  ['payload-over-1-mib', PAYLOAD_BOUND]
].map(([name, blob_length]) => {
  const cbor_length = blobPayloadLength(blob_length)
  return { name, blob_length, cbor_length, valid: cbor_length <= PAYLOAD_BOUND }
})
const sizeOk = sizeCases[0].valid && !sizeCases[1].valid
console.log('  ' + (sizeOk ? 'PASS' : 'FAIL') + ': 1 MiB - 64 blob is within the bound, a 1 MiB blob is over it')
if (!sizeOk) allPass = false

for (const [name, mutation, content] of contentCases) {
  vector_cases.push({ name, inputs: { mutation, payload_cbor_hex: bytesToHex(encode(content)) }, expected: { valid: expectedValid.get(name) ?? false } })
}
for (const { name, blob_length, cbor_length, valid } of sizeCases) {
  vector_cases.push({ name, inputs: { payload_template: '{"blob": "x" repeated blob_length times}', blob_length }, expected: { cbor_length, valid } })
}

console.log('\nOverall:', allPass ? 'PASS' : 'FAIL')
if (!allPass) process.exit(1)

write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F2',
  description: 'The track envelope (§2.2): payload content CID and envelope bytes, envelope id the sha256 hex of id_source; and the inline About record (§2.6) with its operation key. Validation cases (§2.4.1, §2.4.2) give the track payload with one change as `payload_cbor_hex` and expect `valid`; size cases (§2.8.3) give a {blob} payload by length and expect its dag-cbor length and whether it is within the 1 MiB bound.',
  cases: vector_cases
})
