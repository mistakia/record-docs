/**
 * Generate the entry-acceptance vector (F13): receive-side verdicts on
 * crafted signed entries and access-controller chains.
 *
 * Covers §2.1, §2.2, §2.5 to §2.8, §3.1, §3.3, §3.5.1 to §3.5.4, §4.1.1,
 * §4.4.2, §4.5, §4.8, §5.4.2 and §5.4.3: what a receiver does with a library
 * whose chain it resolves, and with the blocks a peer sends it. One case per
 * receive-side case of record-node's conformance suite, named as the case
 * map names it.
 *
 * Expectations are written from the spec rules here, never read back from an
 * implementation: each entry's verdict is declared where the entry is built,
 * and current state is resolved by the §4.4.2 order over the entries that
 * end up accepted. The F10 and F12 entries are read from
 * vectors/capability-vector.json and vectors/label-vector.json, so run this
 * after their generators.
 *
 * Mutation control: RECORD_FIXTURES_SKIP_SIGNATURE_CHECK=1 turns off the
 * reference signature check that decides bad-signature-encoding, and prints
 * which cases' expectations change against the committed vector instead of
 * writing it. It exits non-zero unless bad-signature-encoding changes, with
 * every bad entry now accepted, and nothing else does. The flag exists only
 * for this control; run the generator normally first.
 *
 * Test-only private keys are the scalars k=1, 2, 3 and so on. DO NOT USE for
 * anything real.
 */

import { readFileSync } from 'node:fs'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { base32 } from 'multiformats/bases/base32'
import { base58btc } from 'multiformats/bases/base58'
import { write_vector_file } from './write-vector-file.mjs'
import {
  ABOUT_KEY, build_ac_chain_blocks, build_capability, build_grant, build_labels_put, build_track_put, compute_block_cid, compute_cid,
  derive_library_address, derive_public_key, encode_block, record_key, sha256_hex, sign_raw_entry, signature_valid, swap_first_two_map_entries
} from './signed-entry-builder.mjs'

// The signature mutation control: with this set, entries the reference
// signature check gates are expected accepted, and the script prints which
// runs change instead of writing the vector.
const SKIP_SIGNATURE_CHECK = process.env.RECORD_FIXTURES_SKIP_SIGNATURE_CHECK === '1'

const T0 = 1700000000000
const SIGNED_ENTRY_MAX_BYTES = 256 * 1024
const key = derive_public_key
const OWNER = 1
const OUTSIDER = 2
const CONTENT = compute_cid({ n: 0 })
const TRACK_ID = sha256_hex('AQADtEmSaImS')

// The four libraries of the k=1 identity, each with k=1 its only writer.
const chain_of = (type, name, write_scalars = [OWNER]) => build_ac_chain_blocks({ name, type, write_keys: write_scalars.map(key) })
const RECORDSTORE = chain_of('recordstore', 'library')
const LABELS = chain_of('labels', 'labels')
const LISTENS = chain_of('listens', 'listens')
const IDENTITY = chain_of('identity', 'identity')

// An entry block. `signed` is the decoded object when the bytes are a
// well-formed signed entry, and absent for a block that never decodes.
const entry = (fields, scalar) => sign_raw_entry(fields, scalar)
const raw_block = (bytes, signed) => ({ bytes, hash: compute_block_cid(bytes), ...(signed === undefined ? {} : { signed }) })
const forged = (value) => raw_block(encode_block(value), value)

const put_by = (chain, scalar, payload, { next = [], time = 1, refs = [] } = {}) =>
  entry({ id: chain.address, payload, next: next.map(({ hash }) => hash), refs, clock: { id: key(scalar), time } }, scalar)

const track = (overrides = {}) => build_track_put({ timestamp: T0, ...overrides })
const envelope_with = (overrides) => ({ op: 'PUT', key: TRACK_ID, value: { ...track().value, ...overrides } })

// §4.4.2 state keys: a track PUT or DEL and the About record per operation
// key, a label record per pair, an identity record per (type, key). Entries
// with no state of their own (listens, access records, opaque types, the
// §2.8.4 version 1 entries) have none.
const IDENTITY_TYPES = ['library', 'link', 'pin', 'profile']
const state_keys = (library_type, { payload }) => {
  if (library_type === 'listens') return []
  const type = payload.value?.type
  if (library_type === 'identity') return IDENTITY_TYPES.includes(type) ? [`${type}:${payload.key}`] : []
  if (payload.op === 'DEL') return type === 'track' ? [payload.key] : []
  if (type === 'track') return [payload.key]
  if (type === 'labels') return [...payload.value.set, ...payload.value.unset].map(([track_id, label]) => `label:${track_id}:${label}`)
  if (type === 'about' && !('content' in payload.value)) return [payload.key]
  return []
}

const multihash_of = (hash) => CID.parse(hash, base58btc).multihash.bytes
const compare_bytes = (a, b) => {
  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index] - b[index]
  return a.length - b.length
}
const timestamp_of = ({ payload }) => (typeof payload?.value?.timestamp === 'number' ? payload.value.timestamp : 0)
// §4.4.2: clock.time DESC, then value.timestamp DESC, then the entry hash's
// raw multihash bytes ASC.
const precedes = (a, b) =>
  b.signed.clock.time - a.signed.clock.time || timestamp_of(b.signed) - timestamp_of(a.signed) || compare_bytes(multihash_of(a.hash), multihash_of(b.hash))

const resolve_state = (library_type, effective) => {
  const winners = new Map()
  for (const block of effective) {
    for (const state_key of state_keys(library_type, block.signed)) {
      const current = winners.get(state_key)
      if (current === undefined || precedes(block, current) < 0) winners.set(state_key, block)
    }
  }
  return Object.fromEntries([...winners.keys()].sort().map((state_key) => [state_key, winners.get(state_key).hash]))
}

const sorted_hashes = (blocks) => [...new Set(blocks.map(({ hash }) => hash))].sort()

// One library: its chain blocks and the entry batches delivered in order.
// accept and inert name the entries that end up in the oplog; every other
// delivered block is expected rejected.
const opened = ({ chain, batches, accept = [], inert = [] }) => {
  const delivered = new Map(batches.flat().map((block) => [block.hash, block]))
  const kept = new Set([...accept, ...inert].map(({ hash }) => hash))
  for (const hash of kept) if (!delivered.has(hash)) throw new Error(`expected entry ${hash} is never delivered`)
  return {
    inputs: {
      library_address: chain.address,
      chain_blocks: Object.values(chain.blocks).map(bytesToHex),
      entry_batches: batches.map((batch) => batch.map(({ bytes }) => bytesToHex(bytes)))
    },
    expected: {
      library: 'opened',
      accepted: sorted_hashes(accept),
      inert: sorted_hashes(inert),
      rejected: sorted_hashes([...delivered.values()].filter(({ hash }) => !kept.has(hash))),
      current_state: resolve_state(chain.type, accept)
    }
  }
}

const refused = ({ address, blocks }) => ({
  inputs: { library_address: address, chain_blocks: blocks.map(bytesToHex), entry_batches: [] },
  expected: { library: 'refused' }
})
const refused_chain = (options) => {
  const chain = build_ac_chain_blocks({ write_keys: [key(OWNER)], ...options })
  return refused({ address: chain.address, blocks: Object.values(chain.blocks) })
}

const cases = []
const add = (name, ...runs) => {
  cases.push({ name, inputs: { runs: runs.map(({ inputs }) => inputs) }, expected: { runs: runs.map(({ expected }) => expected) } })
}

// ac-chain.test.ts — §3.5.1 chain resolution.

{
  const garbage = Uint8Array.from([0xff, 0x00])
  add('chain-manifest-malformed',
    refused({ address: `/record/${compute_block_cid(garbage)}/library`, blocks: [garbage] }),
    refused_chain({ manifest: (accessController) => ({ name: 'library', type: 'recordstore', accessController, extra: 1 }) }),
    refused_chain({ manifest: (accessController) => ({ name: 'library', type: 'feed', accessController }) }))
}
add('chain-manifest-name-mismatch', refused_chain({ address_name: 'other' }))
add('chain-wrapper-malformed',
  refused_chain({ wrapper: (address) => ({ params: { address, write: [] }, type: 'static' }) }),
  refused_chain({ wrapper: (address) => ({ address, type: 'static' }) }))
add('chain-wrapper-unrecognised-type', refused_chain({ wrapper: (address) => ({ params: { address }, type: 'orbitdb' }) }))
add('chain-write-list-malformed',
  refused_chain({ write_list: { write: key(OWNER) } }),
  refused_chain({ write_list: { write: [key(OWNER)], admin: [] } }))
add('chain-write-list-invalid-element', refused_chain({ write_list: { write: [key(OWNER), '*'] } }))
{
  const { address, blocks: { wrapper, manifest } } = RECORDSTORE
  add('chain-object-missing', refused({ address, blocks: [wrapper, manifest] }))
}
add('chain-non-static-ac-type', refused_chain({ wrapper: (address) => ({ params: { address }, type: 'ipfs' }) }))

// §3.5.3: a write-list of 0, 1 or 7 keys loads; k=1's track PUT is accepted
// only where k=1 is listed.
add('write-list-of-any-length', ...[[], [1], [1, 2, 3, 4, 5, 6, 7]].map((scalars) => {
  const chain = chain_of('recordstore', 'library', scalars)
  const put = put_by(chain, OWNER, track())
  return opened({ chain, batches: [[put]], accept: scalars.length === 0 ? [] : [put] })
}))

add('signer-outside-write-list', opened({ chain: RECORDSTORE, batches: [[put_by(RECORDSTORE, OUTSIDER, track())]] }))

{
  // Both k=1 and k=2 are listed; k=1's signature relabelled as k=2's fails.
  const chain = chain_of('recordstore', 'library', [OWNER, OUTSIDER])
  const genuine = put_by(chain, OWNER, track())
  const relabelled = forged({ ...genuine.signed, key: key(OUTSIDER) })
  add('entry-key-relabelled', opened({ chain, batches: [[relabelled, genuine]], accept: [genuine] }))
}

{
  // The same k=1 entry against a write-list that lists k=1 and one that does not.
  const listed = chain_of('recordstore', 'library', [OUTSIDER, OWNER])
  const unlisted = chain_of('recordstore', 'library', [OUTSIDER])
  const listed_put = put_by(listed, OWNER, track())
  add('write-list-string-equality',
    opened({ chain: listed, batches: [[listed_put]], accept: [listed_put] }),
    opened({ chain: unlisted, batches: [[put_by(unlisted, OWNER, track())]] }))
}

{
  const first = put_by(RECORDSTORE, OWNER, track({ fingerprint: 'first' }))
  const tampered = forged({ ...put_by(RECORDSTORE, OWNER, track()).signed, sig: put_by(RECORDSTORE, OUTSIDER, track()).signed.sig })
  const outsider = put_by(RECORDSTORE, OUTSIDER, track())
  add('bad-signature-and-outsider', opened({ chain: RECORDSTORE, batches: [[first], [tampered, outsider]], accept: [first] }))
}

{
  // §3.4.3, §3.4.4: a signature that is not lowercase hex of strict low-S
  // DER fails. Each bad entry is a valid owner entry with only its sig
  // replaced: non-hex, the same signature in compact 64-byte form, empty,
  // DER with a trailing byte, and five re-encodings of the same signature
  // that a lax verifier would accept, any of which would let a relay mint a
  // twin entry: uppercase hex, the high-S twin (r, n - s), a long-form
  // length, r with a needless leading zero, and r without the zero that
  // keeps it positive. The reference signature check decides them, beside a
  // control.
  const twins = ['uppercase-hex', 'high-s', 'ber-long-form-length', 'non-minimal-integer', 'negative-integer']
  const der = (block) => block.signed.sig
  const der_integer = (bytes) => [0x02, bytes.length, ...bytes]
  const der_sequence = (body, length_bytes = [body.length]) => bytesToHex(Uint8Array.from([0x30, ...length_bytes, ...body]))
  // r and s as DER integer contents in shortest positive form, from the
  // signature's own DER.
  const integers = (block) => {
    const bytes = hexToBytes(der(block))
    const r = bytes.slice(4, 4 + bytes[3])
    const s = bytes.slice(6 + bytes[3])
    return { r, s }
  }
  const high_bit_r = (block) => (integers(block).r[0] === 0x00)
  // negative-integer needs an r whose top bit is set, so its shortest
  // positive form carries a leading zero to drop. The fingerprint that
  // yields one is found deterministically.
  const owner_entry = (name, accept = () => true) => {
    for (let attempt = 0; ; attempt += 1) {
      const block = put_by(RECORDSTORE, OWNER, track({ fingerprint: attempt === 0 ? `sig-${name}` : `sig-${name}-${attempt}` }))
      if (accept(block)) return block
    }
  }
  const [control, ...genuine] = ['control', 'non-hex', 'compact', 'empty', 'trailing', ...twins].map((name) => owner_entry(name, name === 'negative-integer' ? high_bit_r : undefined))
  const encodings = [
    (block) => `zz${der(block).slice(2)}`,
    (block) => bytesToHex(secp256k1.Signature.fromBytes(hexToBytes(der(block)), 'der').toBytes('compact')),
    () => '',
    (block) => `${der(block)}00`,
    (block) => der(block).toUpperCase(),
    (block) => {
      const { r, s } = secp256k1.Signature.fromBytes(hexToBytes(der(block)), 'der')
      return bytesToHex(new secp256k1.Signature(r, secp256k1.Point.CURVE().n - s).toBytes('der'))
    },
    (block) => {
      const body = hexToBytes(der(block)).slice(2)
      return der_sequence(body, [0x81, body.length])
    },
    (block) => {
      const { r, s } = integers(block)
      return der_sequence([...der_integer([0x00, ...r]), ...der_integer(s)])
    },
    (block) => {
      const { r, s } = integers(block)
      return der_sequence([...der_integer(r.slice(1)), ...der_integer(s)])
    }
  ]
  const bad = genuine.map((block, index) => forged({ ...block.signed, sig: encodings[index](block) }))
  if (!genuine.every(({ signed }) => signature_valid(signed))) throw new Error('a bad-signature-encoding source signature does not verify')
  // Each re-encoding twin carries the same signature as its source: read
  // laxly (any hex case, any length form, integers unsigned), it gives the
  // source's r and s, or r and n - s. The strict check must reject it.
  const lax_integers = (sig) => {
    const bytes = hexToBytes(sig.toLowerCase())
    let at = 1
    const length = bytes[at] & 0x80 ? (at += 1 + (bytes[at] & 0x7f), bytes[at - 1]) : bytes[at++]
    if (bytes[0] !== 0x30 || at + length !== bytes.length) throw new Error('not a DER sequence')
    const read = () => {
      const size = bytes[at + 1]
      const value = BigInt(`0x${bytesToHex(bytes.slice(at + 2, at + 2 + size))}`)
      at += 2 + size
      return value
    }
    return { r: read(), s: read() }
  }
  for (const [offset, name] of twins.entries()) {
    const index = 4 + offset
    const source = secp256k1.Signature.fromBytes(hexToBytes(der(genuine[index])), 'der')
    const twin = bad[index].signed.sig
    const { r, s } = lax_integers(twin)
    const same_signature = r === source.r && (s === source.s || s === secp256k1.Point.CURVE().n - source.s)
    if (twin === der(genuine[index]) || !same_signature || signature_valid({ ...genuine[index].signed, sig: twin })) throw new Error(`bad-signature-encoding twin ${name} is not a rejected re-encoding of its source signature`)
  }
  const signed_only = (blocks) => blocks.filter(({ signed }) => SKIP_SIGNATURE_CHECK || signature_valid(signed))
  add('bad-signature-encoding', opened({ chain: RECORDSTORE, batches: [[control, ...bad]], accept: signed_only([control, ...bad]) }))
}

// capabilities.test.ts — the F10 recordstore entries, in one batch and one
// entry at a time in clock order, end in the same verdicts and state.

const f10 = JSON.parse(readFileSync(new URL('./vectors/capability-vector.json', import.meta.url), 'utf8'))
const f10_block = ({ inputs }) => {
  const block = forged(inputs.signed)
  if (block.hash !== inputs.entry_hash) throw new Error(`F10 entry ${inputs.entry_hash} re-encodes to ${block.hash}`)
  return block
}
{
  const recordstore = f10.cases.filter(({ inputs }) => inputs.library_type === 'recordstore')
  if (recordstore.some(({ inputs }) => inputs.signed.id !== RECORDSTORE.address)) throw new Error('F10 recordstore entries address another library')
  const blocks = recordstore.map(f10_block)
  const of_verdict = (verdict) => blocks.filter((_, index) => recordstore[index].expected.verdict === verdict)
  const by_clock = [...blocks].sort((a, b) => a.signed.clock.time - b.signed.clock.time)
  const verdicts = { accept: of_verdict('accept'), inert: of_verdict('inert') }
  add('capability-vector-one-entry-at-a-time',
    opened({ chain: RECORDSTORE, batches: [blocks], ...verdicts }),
    opened({ chain: RECORDSTORE, batches: by_clock.map((block) => [block]), ...verdicts }))

  // §5.4.2: W and R without C are rejected; with C in hand all three merge.
  const named = (prefix) => blocks[recordstore.findIndex(({ name }) => name.startsWith(prefix))]
  const [C, W, R] = ['C: ', 'W: ', 'R: '].map(named)
  add('missing-next-rejects-descendants',
    opened({ chain: RECORDSTORE, batches: [[W, R]] }),
    opened({ chain: RECORDSTORE, batches: [[W, R], [C, W, R]], accept: [C, W, R] }))
}

// content-cid.test.ts — §2.1: a non-canonical block is rejected, never
// re-encoded, so its canonical twin's hash is no help to it.
{
  const canonical = put_by(RECORDSTORE, OWNER, track())
  const reordered = raw_block(swap_first_two_map_entries(canonical.bytes))
  if (reordered.bytes.length !== canonical.bytes.length) throw new Error('reordered entry changed length')
  const unordered_map = raw_block(hexToBytes('a2616201616102'))
  add('non-canonical-entry-encoding',
    opened({ chain: RECORDSTORE, batches: [[reordered, unordered_map]] }),
    opened({ chain: RECORDSTORE, batches: [[reordered], [canonical]], accept: [canonical] }))
}

// data-model.test.ts — envelopes, records and operations on receipt.

const owner_puts = (chain, payloads) => payloads.map((payload) => put_by(chain, OWNER, payload))
// §3.5.9: the owner grants k=2 `actions`, then k=2 entries cite that
// capability, which each has in next. Returns the capability entry first.
const grantee_puts = (chain, actions, payloads) => {
  const value = build_capability({ timestamp: T0, ...build_grant(key(OUTSIDER), actions) })
  const capability = put_by(chain, OWNER, { op: 'PUT', key: record_key(value), value })
  return [capability, ...payloads.map((payload) => put_by(chain, OUTSIDER, { ...payload, capability_id: capability.hash }, { next: [capability], time: 2 }))]
}

add('envelope-timestamp-not-integer-ms',
  opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, [1.5, -1, '1611272666695'].map((timestamp) => envelope_with({ timestamp })))] }))
add('envelope-v-not-1', opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, [envelope_with({ v: 2 })])] }))
{
  // A PUT whose value.type is not exactly "track" is never a track: from the
  // owner it is a type this version does not define, or a §2.8.4 version 1
  // envelope, and merges with no state effect (§4.4.1). From a grantee under
  // append_track it is rejected (§3.5.9 step 5), while a track PUT passes.
  const wrong_types = ['Track', 'listen', 'TRACK', '', 'log', 'about'].map((type) => envelope_with({ type }))
  const puts = owner_puts(RECORDSTORE, wrong_types)
  const [capability, control, ...grantee_wrong] = grantee_puts(RECORDSTORE, ['library.append_track'], [track(), ...wrong_types])
  add('envelope-type-not-track',
    opened({ chain: RECORDSTORE, batches: [puts], accept: puts }),
    opened({ chain: RECORDSTORE, batches: [[capability, control, ...grantee_wrong]], accept: [capability, control] }))
}
{
  const legacy = CID.parse(CONTENT, base58btc).toString(base32)
  add('envelope-content-not-base58btc-cid', opened({
    chain: RECORDSTORE,
    batches: [owner_puts(RECORDSTORE, [legacy, 'zdpuAqyy2yLfTpevS4pxfVadSmS14oRNAXMvnAYet9zKwSqZc', 'https://example.com/x'].map((content) => envelope_with({ content })))]
  }))
}
{
  const [put] = owner_puts(RECORDSTORE, [envelope_with({ color: 'red', tags: ['x'] })])
  add('envelope-extras-ignored', opened({ chain: RECORDSTORE, batches: [[put]], accept: [put] }))
}
add('label-record-undefined-field', opened({
  chain: RECORDSTORE,
  batches: [owner_puts(RECORDSTORE, [build_labels_put({ set: [[TRACK_ID, 'a']], timestamp: 1, extras: { note: 'x' } })])]
}))
{
  const about = { type: 'about', v: 1, timestamp: T0, name: 'Mine' }
  const malformed = [{ ...about, bio: 'x' }, { ...about, avatar: CONTENT }].map((value) => ({ op: 'PUT', key: ABOUT_KEY, value }))
  // A version 1 About envelope from the owner of a recordstore is §2.8.4's
  // no-effect entry, so the labels library carries that variant.
  const v1_about = { op: 'PUT', key: ABOUT_KEY, value: { id: ABOUT_KEY, timestamp: 1, v: 1, type: 'about', content: CONTENT } }
  const valid = { op: 'PUT', key: ABOUT_KEY, value: about }
  // A grantee under update_about gets no §2.8.4 exemption: its version 1
  // envelope is a malformed About, and only the valid About passes.
  const [capability, grantee_valid, ...grantee_malformed] = grantee_puts(RECORDSTORE, ['library.update_about'], [valid, ...malformed, v1_about])
  // An owner's version 1 envelope after a valid About merges with no
  // effect: it carries content, so the valid About stays current.
  const [owner_valid] = owner_puts(RECORDSTORE, [valid])
  const owner_v1 = put_by(RECORDSTORE, OWNER, v1_about, { next: [owner_valid], time: 2 })
  add('about-record-bad-shape',
    opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, malformed)] }),
    opened({ chain: LABELS, batches: [owner_puts(LABELS, [...malformed, v1_about])] }),
    opened({ chain: RECORDSTORE, batches: [[capability, grantee_valid, ...grantee_malformed]], accept: [capability, grantee_valid] }),
    opened({ chain: RECORDSTORE, batches: [[owner_valid, owner_v1]], accept: [owner_valid, owner_v1] }))
}
{
  const [labels, about] = owner_puts(LABELS, [
    build_labels_put({ set: [[TRACK_ID, 'a']], timestamp: T0 }),
    { op: 'PUT', key: ABOUT_KEY, value: { type: 'about', v: 1, timestamp: T0, name: 'Mine' } }
  ])
  const mixtape = { op: 'PUT', key: TRACK_ID, value: { type: 'mixtape', v: 1, timestamp: 1 } }
  const refused_puts = owner_puts(LABELS, [envelope_with({}), mixtape])
  const [opaque] = owner_puts(RECORDSTORE, [mixtape])
  add('labels-library-non-label-records',
    opened({ chain: LABELS, batches: [[labels, about, ...refused_puts]], accept: [labels, about] }),
    opened({ chain: RECORDSTORE, batches: [[opaque]], accept: [opaque] }))
}
{
  const listens = owner_puts(LISTENS, ['', 'k'.repeat(129), 'clé', 7].map((clientListenId) => ({ trackId: TRACK_ID, address: LISTENS.address, timestamp: 1, clientListenId })))
  add('listen-client-listen-id-out-of-pattern', opened({ chain: LISTENS, batches: [listens], accept: listens }))
}
{
  const listens = owner_puts(LISTENS, [{ trackId: TRACK_ID, address: LISTENS.address, timestamp: 1, mood: 'sunny' }])
  add('listen-undefined-field-ignored', opened({ chain: LISTENS, batches: [listens], accept: listens }))
}
const del = (type, extras = {}) => ({ op: 'DEL', key: TRACK_ID, value: { type, timestamp: 1, ...extras } })
// From the owner "log" is left out: it is §2.8.4's version 1 Log DEL, which
// version-1-log-and-about-no-effect carries. A grantee gets no such
// exemption, and no action authorises a DEL (§3.5.6), so all five are
// rejected while its track PUT passes.
{
  const [capability, control, ...grantee_dels] = grantee_puts(RECORDSTORE, ['library.append_track'], [track(), ...['log', 'labels', 'about', 'listen', 'Track'].map((type) => del(type))])
  add('recordstore-del-type-not-track',
    opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, ['labels', 'about', 'listen', 'Track'].map((type) => del(type)))] }),
    opened({ chain: RECORDSTORE, batches: [[capability, control, ...grantee_dels]], accept: [capability, control] }))
}
add('labels-library-del', opened({ chain: LABELS, batches: [owner_puts(LABELS, [del('track')])] }))
add('del-with-content-cid', opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, [del('track', { content: CONTENT })])] }))
{
  const v1 = (type) => ({ id: TRACK_ID, timestamp: 1, v: 1, type, content: 'zb2rhdbktDmX3nRxMzU1aman9dqYXpvDwgii4QZzC2QFyYwn9' })
  const blocks = owner_puts(RECORDSTORE, [del('log'), { op: 'PUT', key: TRACK_ID, value: v1('log') }, { op: 'PUT', key: TRACK_ID, value: v1('about') }])
  add('version-1-log-and-about-no-effect', opened({ chain: RECORDSTORE, batches: [blocks], accept: blocks }))
}
{
  const [listen, del_entry, put] = owner_puts(LISTENS, [{ trackId: TRACK_ID, address: LISTENS.address, timestamp: 1 }, del('track'), track()])
  add('listens-library-del', opened({ chain: LISTENS, batches: [[listen, del_entry, put]], accept: [listen] }))
}

// id-derivation.test.ts — §2.2 envelope ids.

{
  const upper = TRACK_ID.toUpperCase()
  add('envelope-id-uppercase', opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, [{ op: 'PUT', key: upper, value: { ...track().value, id: upper } }])] }))
  const ids = [`sha256:${TRACK_ID}`, TRACK_ID.match(/.{8}/g).join('-')]
  add('envelope-id-prefixed-or-split', opened({ chain: RECORDSTORE, batches: [owner_puts(RECORDSTORE, ids.map((id) => ({ op: 'PUT', key: id, value: { ...track().value, id } })))] }))
}

// identity-and-access.test.ts — §3.1 key form, §3.3 abandoned writers.

{
  const owner_key = key(OWNER)
  const bad_keys = [owner_key.toUpperCase(), owner_key.slice(0, 64), `05${owner_key.slice(2)}`, 42]
  const genuine = put_by(RECORDSTORE, OWNER, track())
  add('entry-key-not-compressed-hex',
    opened({ chain: RECORDSTORE, batches: [bad_keys.map((bad) => forged({ ...genuine.signed, key: bad }))] }),
    ...bad_keys.map((bad) => refused_chain({ write_list: { write: [bad] } })))
}
{
  const old = put_by(RECORDSTORE, OWNER, track({ fingerprint: 'old', timestamp: 1 }))
  const older = put_by(RECORDSTORE, OWNER, track({ fingerprint: 'older', timestamp: 2 }), { next: [old], time: 2 })
  add('abandoned-writer-entries-accepted', opened({ chain: RECORDSTORE, batches: [[old, older]], accept: [old, older] }))
}

// identity-library.test.ts — §4.8 records.

{
  const OWN = RECORDSTORE.address
  const FRIEND = derive_library_address(key(2), 'recordstore', 'library')
  const PIN_SOURCE_CID = 'zb2rhdbktDmX3nRxMzU1aman9dqYXpvDwgii4QZzC2QFyYwn9'
  const PROFILE_KEY = sha256_hex('profile')
  const malformed = [
    { op: 'PUT', key: sha256_hex(PIN_SOURCE_CID), value: { type: 'pin', v: 1, timestamp: T0, cid: PIN_SOURCE_CID } },
    { op: 'PUT', key: sha256_hex(FRIEND), value: { type: 'link', v: 1, timestamp: T0, address: FRIEND, alias: 'x'.repeat(129) } },
    { op: 'PUT', key: sha256_hex(FRIEND), value: { type: 'link', v: 1, timestamp: T0, address: 'not-an-address' } },
    { op: 'PUT', key: sha256_hex(OWN), value: { type: 'library', v: 1, timestamp: T0, address: OWN, extra: true } },
    { op: 'PUT', key: sha256_hex(FRIEND), value: { type: 'library', v: 1, timestamp: T0, address: OWN } },
    { op: 'DEL', key: sha256_hex(OWN), value: { type: 'library', timestamp: T0, address: OWN } },
    { op: 'DEL', key: PROFILE_KEY, value: { type: 'profile', timestamp: T0 } },
    { op: 'PUT', key: PROFILE_KEY, value: { type: 'profile', v: 1, timestamp: T0, avatar: 'https://example.com/a.png' } },
    { op: 'PUT', key: PROFILE_KEY, value: { type: 'profile', v: 1, timestamp: T0, name: 'x'.repeat(129) } },
    { op: 'PUT', key: sha256_hex(OWN), value: { type: 'profile', v: 1, timestamp: T0, name: 'Test' } }
  ]
  add('identity-library-malformed-records', opened({ chain: IDENTITY, batches: [owner_puts(IDENTITY, malformed)] }))
  const link = { op: 'PUT', key: sha256_hex(FRIEND), value: { type: 'link', v: 1, timestamp: T0, address: FRIEND } }
  add('identity-library-foreign-signer-or-capability-id', opened({
    chain: IDENTITY,
    batches: [[put_by(IDENTITY, 2, link), put_by(IDENTITY, OWNER, { ...link, capability_id: 'zx' })]]
  }))
  const [unknown] = owner_puts(IDENTITY, [{ op: 'PUT', key: 'anything', value: { type: 'playlist', v: 1, timestamp: T0 } }])
  add('identity-library-unknown-record-type', opened({ chain: IDENTITY, batches: [[unknown]], accept: [unknown] }))
}

// label-vector.test.ts — the F12 entries in one batch, and one entry at a
// time in clock order with ties both ways round.
{
  const f12 = JSON.parse(readFileSync(new URL('./vectors/label-vector.json', import.meta.url), 'utf8')).cases[0].inputs
  if (f12.library !== RECORDSTORE.address) throw new Error('F12 entries address another library')
  const blocks = f12.entries.map(({ entry_hash, signed }) => {
    const block = forged(signed)
    if (block.hash !== entry_hash) throw new Error(`F12 entry ${entry_hash} re-encodes to ${block.hash}`)
    return block
  })
  const clock = (block) => block.signed.clock.time
  const one_at_a_time = (ordered) => opened({ chain: RECORDSTORE, batches: ordered.map((block) => [block]), accept: blocks })
  add('label-vector-one-entry-at-a-time',
    opened({ chain: RECORDSTORE, batches: [[...blocks].reverse()], accept: blocks }),
    one_at_a_time([...blocks].sort((a, b) => clock(a) - clock(b))),
    one_at_a_time([...blocks].reverse().sort((a, b) => clock(a) - clock(b))))
}

// library-structure.test.ts — §4.1.1.
{
  const genuine = put_by(RECORDSTORE, OWNER, track())
  const relabelled_v1 = forged({ ...genuine.signed, v: 1 })
  const signed_v1 = entry({ id: RECORDSTORE.address, payload: track({ fingerprint: 'v1' }), v: 1, clock: { id: key(OWNER), time: 1 } }, OWNER)
  add('signed-entry-v-not-2', opened({ chain: RECORDSTORE, batches: [[genuine, relabelled_v1, signed_v1]], accept: [genuine] }))
}

// merge-ordering.test.ts — §4.4.2 and §4.5. alice, bob and carol are k=1,
// k=2 and k=3; every race entry PUTs the same track id.

const [ALICE, BOB, CAROL] = [1, 2, 3]
const RACE = 'race-fingerprint'
const ladder = (chain, height) => {
  const rungs = []
  for (let time = 1; time <= height; time++) {
    rungs.push(put_by(chain, ALICE, track({ fingerprint: `rung-${time}`, timestamp: time }), { next: rungs.slice(-1), time }))
  }
  return rungs
}
// An entry at clock time t cites rung t - 1, since §4.2 checks time against next.
const race_put = ({ chain, scalar, time, timestamp, n = 0, rungs = [] }) =>
  put_by(chain, scalar, track({ fingerprint: RACE, timestamp, content: { n } }), { next: time === 1 || rungs.length === 0 ? [] : [rungs[time - 2]], time })
const ALL_THREE = chain_of('recordstore', 'library', [ALICE, BOB, CAROL])

{
  const rungs = ladder(ALL_THREE, 2)
  const blocks = [...rungs, ...[ALICE, BOB, CAROL].flatMap((scalar, index) => [
    race_put({ chain: ALL_THREE, scalar, time: 3, timestamp: 50, n: index, rungs }),
    race_put({ chain: ALL_THREE, scalar, time: 1 + index, timestamp: 70, n: 10 + index, rungs })
  ])]
  const by_clock = [...blocks].sort((a, b) => a.signed.clock.time - b.signed.clock.time)
  add('same-entries-either-order',
    opened({ chain: ALL_THREE, batches: [blocks], accept: blocks }),
    opened({ chain: ALL_THREE, batches: [[...blocks].reverse()], accept: blocks }),
    opened({ chain: ALL_THREE, batches: by_clock.map((block) => [block]), accept: blocks }))
}
{
  const chain = chain_of('recordstore', 'library', [ALICE, BOB])
  const rungs = ladder(chain, 8)
  const high = race_put({ chain, scalar: ALICE, time: 9, timestamp: 1, rungs })
  const low = race_put({ chain, scalar: BOB, time: 3, timestamp: 1, rungs })
  add('late-lower-entry-keeps-current', opened({ chain, batches: [[...rungs, high], [low]], accept: [...rungs, high, low] }))
}
{
  const good = race_put({ chain: RECORDSTORE, scalar: ALICE, time: 1, timestamp: 1 })
  const forged_entry = race_put({ chain: RECORDSTORE, scalar: BOB, time: 9, timestamp: 9 })
  add('unauthorised-entry-absent-from-state', opened({ chain: RECORDSTORE, batches: [[forged_entry, good]], accept: [good] }))
}
{
  const single = race_put({ chain: RECORDSTORE, scalar: ALICE, time: 1, timestamp: 1 })
  add('duplicate-entry-no-op', opened({ chain: RECORDSTORE, batches: [[single, single], [single]], accept: [single] }))
}
{
  // Each writer's own chain: the shared key, its own key, and for bob a DEL
  // of the shared key.
  const race_key = sha256_hex(RACE)
  const [a, b, c] = [ALICE, BOB, CAROL].map((scalar, index) => {
    const shared = put_by(ALL_THREE, scalar, track({ fingerprint: RACE, timestamp: 100 + index, content: { index } }))
    const own = put_by(ALL_THREE, scalar, track({ fingerprint: `own-${index}`, timestamp: 100 }), { next: [shared], time: 2 })
    const tombstone = index === 1 ? [put_by(ALL_THREE, scalar, { op: 'DEL', key: race_key, value: { type: 'track', timestamp: 300 } }, { next: [own], time: 3 })] : []
    return [shared, own, ...tombstone]
  })
  const all = [...a, ...b, ...c]
  add('merge-associative-commutative',
    opened({ chain: ALL_THREE, batches: [[...a, ...b], c], accept: all }),
    opened({ chain: ALL_THREE, batches: [a, [...b, ...c]], accept: all }),
    opened({ chain: ALL_THREE, batches: [c, [...b, ...a]], accept: all }))
}
{
  const rungs = ladder(ALL_THREE, 4)
  const blocks = [ALICE, BOB, CAROL].flatMap((scalar, index) => [1, 2, 3].map((time) =>
    race_put({ chain: ALL_THREE, scalar, time: time + index, timestamp: 10 * time, n: index * 10 + time, rungs })))
  const all = [...rungs, ...blocks]
  add('split-batches-equal-union',
    opened({ chain: ALL_THREE, batches: [[...rungs, ...blocks.slice(0, 4)], blocks.slice(4)], accept: all }),
    opened({ chain: ALL_THREE, batches: [[...all].reverse()], accept: all }))
}

// replication.test.ts — §5.4.3: two writers' concurrent branches touching
// the same keys, merged as one union or either branch first.
{
  const chain = chain_of('recordstore', 'library', [ALICE, BOB])
  const branches = [ALICE, BOB].map((scalar, branch) => {
    const fork = []
    for (let index = 0; index < 4; index++) {
      fork.push(put_by(chain, scalar, track({ fingerprint: `AQADshared${index % 2}`, content: { branch, index }, timestamp: T0 + index }), { next: fork.slice(-1), time: index + 1 }))
    }
    return fork
  })
  const all = branches.flat()
  add('concurrent-branches-any-order',
    opened({ chain, batches: [all], accept: all }),
    opened({ chain, batches: branches, accept: all }),
    opened({ chain, batches: [...branches].reverse(), accept: all }))
}

// size-bounds.test.ts — §2.8.3.
{
  // A PUT whose envelope carries an unknown extra padded to an exact size.
  const padded = (size, timestamp) => {
    let padding = size - 400
    for (let attempt = 0; attempt < 16; attempt++) {
      const block = put_by(RECORDSTORE, OWNER, track({ timestamp, extras: { padding: 'x'.repeat(padding) } }))
      if (block.bytes.length === size) return block
      padding += size - block.bytes.length
    }
    throw new Error(`no padding reaches ${size} bytes`)
  }
  const at_bound = padded(SIGNED_ENTRY_MAX_BYTES, T0)
  const over_bound = padded(SIGNED_ENTRY_MAX_BYTES + 1, T0 + 1)
  add('signed-entry-over-256-kib', opened({ chain: RECORDSTORE, batches: [[at_bound, over_bound]], accept: [at_bound] }))

  const record = (count) => put_by(RECORDSTORE, OWNER, build_labels_put({ set: Array.from({ length: count }, (_, index) => [TRACK_ID, `label-${index}`]), timestamp: 1 }))
  const thousand = record(1000)
  const four_thousand = record(4000)
  if (four_thousand.bytes.length <= SIGNED_ENTRY_MAX_BYTES) throw new Error('the 4000-pair record is within the entry bound')
  add('label-record-1000-and-4000-pairs', opened({ chain: RECORDSTORE, batches: [[thousand], [four_thousand]], accept: [thousand] }))
}

// traversal-bounds.test.ts — §5.4.2.
{
  const hashes = (count) => Array.from({ length: count }, (_, index) => compute_cid({ index }))
  const fan_out = (field, count) => entry({ id: RECORDSTORE.address, payload: track(), [field]: hashes(count), clock: { id: key(OWNER), time: 1 } }, OWNER)
  const at_cap = fan_out('refs', 256)
  add('next-or-refs-over-256', opened({ chain: RECORDSTORE, batches: [[fan_out('next', 257), fan_out('refs', 257), at_cap]], accept: [at_cap] }))

  const root = put_by(RECORDSTORE, OWNER, track({ fingerprint: 'root' }))
  const middle = put_by(RECORDSTORE, OWNER, track({ fingerprint: 'middle' }), { next: [root], time: 2 })
  const tip = put_by(RECORDSTORE, OWNER, track({ fingerprint: 'tip' }), { next: [middle], time: 3 })
  add('missing-ancestor-defers-descendants',
    opened({ chain: RECORDSTORE, batches: [[middle, tip]] }),
    opened({ chain: RECORDSTORE, batches: [[middle, tip], [root], [middle, tip]], accept: [root, middle, tip] }))
}

const summary = ({ expected }) => expected.runs.map((run) => run.library === 'refused' ? 'refused' : `${run.accepted.length} accepted, ${run.inert.length} inert, ${run.rejected.length} rejected`).join(' | ')

// The mutation control compares against the committed vector, so run the
// generator normally first. Only bad-signature-encoding may change, and it
// must: each bad entry is expected accepted once the check is off.
if (SKIP_SIGNATURE_CHECK) {
  const committed = new Map(JSON.parse(readFileSync(new URL('./vectors/entry-acceptance-vector.json', import.meta.url), 'utf8')).cases.map((item) => [item.name, item]))
  console.log('=== F13 signature mutation control (signature check off) ===\n')
  const flipped = cases.filter((item) => JSON.stringify(item.expected) !== JSON.stringify(committed.get(item.name)?.expected))
  for (const item of flipped) console.log(`  FLIPS: ${item.name}: ${summary(committed.get(item.name) ?? { expected: { runs: [] } })} -> ${summary(item)}`)
  const control_ok = flipped.length === 1 && flipped[0].name === 'bad-signature-encoding' && flipped[0].expected.runs[0].rejected.length === 0
  console.log('\nControl:', control_ok ? 'PASS' : 'FAIL', '(no vector written)')
  process.exit(control_ok ? 0 : 1)
}

console.log('=== F13 Entry-Acceptance Vector ===\n')
for (const item of cases) console.log(`${item.name}: ${summary(item)}`)

write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F13',
  description: 'Entry acceptance (§2.1 to §2.8, §3.1, §3.3, §3.5.1 to §3.5.4, §4.1.1, §4.4.2, §4.5, §4.8, §5.4.2, §5.4.3): receive-side verdicts on crafted signed entries and AC chains. ' +
    'Each case holds one or more independent runs; inputs.runs[i] pairs with expected.runs[i]. A run starts from an empty oplog: library_address is the address to open, ' +
    'chain_blocks the hex dag-cbor blocks a receiver can fetch for its AC chain (each addressed by its own CID), and entry_batches the hex signed-entry blocks delivered in order, one merge per batch. ' +
    'expected.library is "refused" when the chain does not resolve (a refused run delivers no entries and carries nothing else) or "opened". For an opened library, after the last batch: ' +
    'accepted holds the entry hashes in the oplog and not inert, inert those in the oplog made inert by a revocation (§3.5.10), and rejected every other delivered block, hashed as received: not in the oplog after the last batch for any reason, including a block deferred for a missing ancestor that never arrived ' +
    '(base58btc CIDv1, dag-cbor codec, sha3-512 of the exact bytes, so a non-canonical block keeps its own hash). Each list is sorted and deduplicated. ' +
    'current_state maps each state key to the entry hash current for it under §4.4.2 among accepted entries: a track PUT or DEL and the About record under the operation key, ' +
    'a label pair under "label:<track_id>:<label>" (split on the first two colons, since a label may contain one), an About record that carries a content field is not a state key, an identity record under "<record type>:<operation key>". Keys with no current entry are absent. ' +
    'Verdicts only: the spec defines no rejection reason codes.',
  cases
})
