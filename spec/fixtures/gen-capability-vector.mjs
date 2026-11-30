/**
 * Generate the capability vector for spec §3.5.4 – §3.5.10.
 *
 * Covers wire-format claim sections: §3.4.4, §3.5.4, §3.5.5, §3.5.6, §3.5.7,
 * §3.5.8, §3.5.9, §3.5.10, §4.2 (clock verification).
 *
 * Builds entries in the F3 recordstore library (owner k=1), plus a few in
 * the same owner's labels, listens and identity libraries, as independent
 * branches:
 *   - C: k=2 may write labels under the prefix "mix/" until an expiry; a
 *     write under C, the owner's revocation of C, a write concurrent with it
 *     (inert), a write after it (rejected), and one reject per check
 *   - shape and fail-closed cases: a malformed capability, unknown filter,
 *     grantee, and condition types, an owner entry carrying capability_id,
 *     capability_id in labels, listens and identity libraries, a forged clock
 *   - label records (§2.5): labelling an unheld track, an unset, a filter
 *     checked per pair, malformed records, and the labels library's
 *     admitted record types
 *   - delegation: grants within and beyond the delegator's actions, a
 *     filtered delegator, a delegated revocation (effective, then a write
 *     after it is inert), an out-of-scope revocation, a write after the
 *     owner revokes the parent, a chain of 9, and a self-revocation
 *   - two interacting delegated revocations, where the lower-clock one
 *     stays effective though a later one withdraws its authority
 *   - head fan-out: a grantee leaves 257 heads; the owner appends citing
 *     256, then converges to one head; citing all 257 is rejected
 *   - signatures: an owner track PUT signed over other content, a capability
 *     widened after signing and a write citing it, a grantee write carrying
 *     another key's signature, a label write changed within its filter after
 *     signing, a delegated grant re-dated after signing and a write under
 *     it, and a revocation carrying another entry's signature, which is
 *     never effective, so a write concurrent with it stays accepted
 *
 * A reference verifier in this file applies the §3.5.4 signature check,
 * §3.5.9, §3.5.10, and the §4.2 clock check. The script fails unless every
 * verdict matches the table.
 *
 * Mutation control: RECORD_FIXTURES_SKIP_SIGNATURE_CHECK=1 turns the
 * signature check off and prints which verdicts flip instead of writing the
 * vector. It exits non-zero unless every signature case (a forged entry or
 * one that depends on it) flips and no other case does, which proves the
 * signature and nothing else decides them. The flag exists only for this
 * control.
 *
 * Test-only private keys k=1 to k=4. DO NOT USE for anything real.
 */

import { encode } from '@ipld/dag-cbor'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { base58btc } from 'multiformats/bases/base58'
import { write_vector_file } from './write-vector-file.mjs'
import {
  build_capability, build_grant, build_revocation, compute_cid, derive_library_address, derive_public_key, sha256_hex, sign_entry,
  signature_valid
} from './signed-entry-builder.mjs'

// The signature mutation control: with this set the reference verifier skips
// its signature step, and the script reports which verdicts flip instead of
// writing the vector.
const SKIP_SIGNATURE_CHECK = process.env.RECORD_FIXTURES_SKIP_SIGNATURE_CHECK === '1'

const OWNER = derive_public_key(1)
const K2 = derive_public_key(2)
const K3 = derive_public_key(3)
const K4 = derive_public_key(4)
const LIBRARY = derive_library_address(OWNER, 'recordstore', 'library')
const LISTENS = derive_library_address(OWNER, 'listens', 'listens')
const IDENTITY = derive_library_address(OWNER, 'identity', 'identity')
const LABELS = derive_library_address(OWNER, 'labels', 'labels')
const LIBRARY_TYPE = new Map([[LIBRARY, 'recordstore'], [LISTENS, 'listens'], [IDENTITY, 'identity'], [LABELS, 'labels']])
const WRITE_LIST = [OWNER]
// §2.2.1 F2 track content CID.
const TRACK_CONTENT = 'zBwWX8s8jVcoQvakEsZzXaVeakz5eXiyaqb6jPBdQ4wYyz2LT8iKXYneYTrRWxqtEhcyyv8sMcL5ivsGosuE4saCCimeb'
const ABOUT_KEY = sha256_hex('about')
const TRACK_A = 'cd24f44d2ee1fb5dba99a6cac74f0398f5a909f3341688d19ea59926c8ef693f'
const TRACK_B = sha256_hex('track-b')
const TRACK_T = sha256_hex('track-t')
const T0 = 1700000000000
const EXPIRES_AT = T0 + 100000

// --- Entry construction (§3.4, §2.8.1, §4.2) ---

const entries = new Map()
const label_of = new Map()

// The clock follows §4.2 unless a case forges it.
const build_signed = ({ k, next = [], value, op = 'PUT', key, capability_id, library = LIBRARY, time, payload, signer = k }) => {
  const body = payload ?? { op, key: key ?? sha256_hex(encode(value)), value }
  if (capability_id !== undefined) body.capability_id = capability_id
  const clock_time = time ?? (next.length ? Math.max(...next.map((h) => entries.get(h).clock.time)) + 1 : 1)
  const unsigned = { id: library, payload: body, next, refs: [], v: 2, clock: { id: derive_public_key(k), time: clock_time } }
  return sign_entry(unsigned, signer).signed
}
const store = (label, signed) => {
  const hash = compute_cid(signed)
  entries.set(hash, signed)
  label_of.set(hash, label)
  return hash
}
const append = (label, fields) => store(label, build_signed(fields))

// §3.4.4: an entry signed as append signs it, then changed by tamper(signed)
// and stored under its own CID, so only its signature is wrong; entries
// citing it fall with it as descendants of a rejected entry. `signer` signs
// in place of k; tamper then restores k's key.
const signature_cases = new Set()
const forge = (label, fields, tamper) => {
  const signed = structuredClone(build_signed(fields))
  tamper(signed)
  if (signature_valid(signed)) throw new Error(`forged entry still verifies: ${label}`)
  const hash = store(label, signed)
  signature_cases.add(hash)
  return hash
}
// A record value's derived key follows the tampered value, so the record
// stays well formed (§2.5, §3.5.5).
const rekey = (signed) => { signed.payload.key = sha256_hex(encode(signed.payload.value)) }

const track = (id, timestamp) => ({ id, timestamp, v: 1, type: 'track', content: TRACK_CONTENT })
const about = (timestamp) => ({ type: 'about', v: 1, timestamp, name: 'Library' })
const labels = (timestamp, set = [], unset = []) => ({ type: 'labels', v: 1, timestamp, set, unset })

// --- Shapes (§3.5.5, §3.5.7, §3.5.8): 'ok', 'unknown' (fail closed), or 'malformed' (reject) ---

const is_map = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const is_scalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v)
const is_pubkey = (v) => typeof v === 'string' && /^0[23][0-9a-f]{64}$/.test(v)
const is_uint = (v) => Number.isSafeInteger(v) && v >= 0
const extra_fields = (node, keys) => Object.keys(node).some((k) => !keys.includes(k))
const worst = (...results) => (results.includes('malformed') ? 'malformed' : results.includes('unknown') ? 'unknown' : 'ok')

const filter_shape = (node, depth = 1) => {
  if (depth > 16 || !is_map(node) || typeof node.type !== 'string') return 'malformed'
  const known = (keys, ok) => (!ok ? 'malformed' : extra_fields(node, keys) ? 'unknown' : 'ok')
  switch (node.type) {
    case 'match': {
      const fields = is_map(node.fields) ? Object.values(node.fields) : []
      return known(['type', 'fields'], fields.length >= 1 && fields.length <= 16 && fields.every(is_scalar))
    }
    case 'any_of':
      return known(['type', 'field', 'values'], typeof node.field === 'string' && Array.isArray(node.values) &&
        node.values.length >= 1 && node.values.length <= 256 && node.values.every(is_scalar))
    case 'range': {
      const bounds = ['gte', 'gt', 'lte', 'lt'].filter((b) => b in node)
      return known(['type', 'field', 'gte', 'gt', 'lte', 'lt'], typeof node.field === 'string' && bounds.length >= 1 &&
        bounds.every((b) => typeof node[b] === 'number'))
    }
    case 'prefix':
      return known(['type', 'field', 'prefix'], typeof node.field === 'string' && typeof node.prefix === 'string' &&
        node.prefix.length > 0 && Buffer.byteLength(node.prefix, 'utf8') <= 128)
    case 'and':
    case 'or': {
      const ok = Array.isArray(node.filters) && node.filters.length >= 1 && node.filters.length <= 64
      return worst(known(['type', 'filters'], ok), ...(ok ? node.filters.map((f) => filter_shape(f, depth + 1)) : []))
    }
    case 'not':
      return worst(known(['type', 'filter'], 'filter' in node), filter_shape(node.filter, depth + 1))
    default:
      return 'unknown'
  }
}

const grantee_shape = (g) => {
  if (!is_map(g) || typeof g.type !== 'string') return 'malformed'
  if (g.type === 'key') return !is_pubkey(g.key) ? 'malformed' : extra_fields(g, ['type', 'key']) ? 'unknown' : 'ok'
  if (g.type === 'key_set') {
    const ok = Array.isArray(g.keys) && g.keys.length >= 1 && g.keys.length <= 256 && g.keys.every(is_pubkey)
    return !ok ? 'malformed' : extra_fields(g, ['type', 'keys']) ? 'unknown' : 'ok'
  }
  return 'unknown'
}

const condition_shape = (c) => {
  if (!is_map(c) || typeof c.type !== 'string') return 'malformed'
  if (c.type === 'expires_at') return !is_uint(c.at) ? 'malformed' : extra_fields(c, ['type', 'at']) ? 'unknown' : 'ok'
  return 'unknown'
}

const CAPABILITY_FIELDS = ['type', 'v', 'timestamp', 'grantee', 'actions', 'filter', 'conditions']
const capability_shape = (r) => {
  const conditions = r.conditions ?? []
  const base = r.v === 1 && is_uint(r.timestamp) && Array.isArray(r.actions) && r.actions.length >= 1 &&
    r.actions.length <= 16 && r.actions.every((a) => typeof a === 'string') && Array.isArray(conditions) &&
    conditions.length <= 16
  if (!base) return 'malformed'
  return worst(extra_fields(r, CAPABILITY_FIELDS) ? 'unknown' : 'ok', grantee_shape(r.grantee),
    r.filter === undefined ? 'ok' : filter_shape(r.filter), ...conditions.map(condition_shape))
}
const revocation_shape = (r) =>
  r.v === 1 && is_uint(r.timestamp) && typeof r.revokes === 'string' && !extra_fields(r, ['type', 'v', 'timestamp', 'revokes'])
    ? 'ok'
    : 'malformed'

// §2.5: NFC, 1 to 128 UTF-8 bytes, no control characters; each pair once.
const is_track_id = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const is_label = (v) => typeof v === 'string' && v.length > 0 && v.normalize('NFC') === v &&
  Buffer.byteLength(v, 'utf8') <= 128 && !/\p{Cc}/u.test(v)
const is_pair = (p) => Array.isArray(p) && p.length === 2 && is_track_id(p[0]) && is_label(p[1])
const labels_shape = (r) => {
  if (!is_uint(r.timestamp) || r.v !== 1 || extra_fields(r, ['type', 'v', 'timestamp', 'set', 'unset'])) return 'malformed'
  if (!Array.isArray(r.set) || !Array.isArray(r.unset) || r.set.length + r.unset.length === 0) return 'malformed'
  const pairs = [...r.set, ...r.unset]
  if (!pairs.every(is_pair)) return 'malformed'
  return new Set(pairs.map((p) => p.join('\n'))).size === pairs.length ? 'ok' : 'malformed'
}
// §2.6.
const about_shape = (r) =>
  r.v === 1 && is_uint(r.timestamp) && typeof r.name === 'string' && r.name.length > 0 &&
  Buffer.byteLength(r.name, 'utf8') <= 128 && !extra_fields(r, ['type', 'v', 'timestamp', 'name'])
    ? 'ok'
    : 'malformed'

const is_v1_envelope = (v) => is_map(v) && ['log', 'about'].includes(v.type) && typeof v.content === 'string' &&
  typeof v.id === 'string' && v.v === 1 && is_uint(v.timestamp)

// §2.8.1: what a PUT value may be, per library type.
const ADMITTED = {
  recordstore: ['track', 'labels', 'about', 'capability', 'revocation'],
  labels: ['labels', 'about']
}

// A record of a type this version defines must be well formed, with its derived key (§2.5, §2.6, §3.5.5).
const record_malformed = (payload) => {
  const { value } = payload
  if (!is_map(value)) return false
  switch (value.type) {
    case 'capability': return payload.key !== sha256_hex(encode(value)) || capability_shape(value) === 'malformed'
    case 'revocation': return payload.key !== sha256_hex(encode(value)) || revocation_shape(value) === 'malformed'
    case 'labels': return payload.key !== sha256_hex(encode(value)) || labels_shape(value) === 'malformed'
    case 'about': return payload.key !== ABOUT_KEY || about_shape(value) === 'malformed'
    default: return false
  }
}

// --- Evaluation ---

const resolve = (subject, path) =>
  path.split('.').reduce((cur, step) => (is_map(cur) && step in cur ? cur[step] : undefined), subject)
const holds_value = (resolved, v) =>
  Array.isArray(resolved) ? resolved.some((x) => typeof x === typeof v && x === v) : resolved !== undefined && typeof resolved === typeof v && resolved === v
const evaluate = (node, subject) => {
  switch (node.type) {
    case 'match': return Object.entries(node.fields).every(([path, v]) => holds_value(resolve(subject, path), v))
    case 'any_of': return node.values.some((v) => holds_value(resolve(subject, node.field), v))
    case 'range': {
      const x = resolve(subject, node.field)
      return typeof x === 'number' && (!('gte' in node) || x >= node.gte) && (!('gt' in node) || x > node.gt) &&
        (!('lte' in node) || x <= node.lte) && (!('lt' in node) || x < node.lt)
    }
    case 'prefix': {
      const x = resolve(subject, node.field)
      const starts = (v) => typeof v === 'string' && v.startsWith(node.prefix)
      return Array.isArray(x) ? x.some(starts) : starts(x)
    }
    case 'and': return node.filters.every((f) => evaluate(f, subject))
    case 'or': return node.filters.some((f) => evaluate(f, subject))
    case 'not': return !evaluate(node.filter, subject)
  }
}
const filter_matches = (filter, subject) => filter === undefined || (filter_shape(filter) === 'ok' && evaluate(filter, subject))
const grantee_matches = (g, key) =>
  grantee_shape(g) === 'ok' && (g.type === 'key' ? g.key === key : g.keys.includes(key))
const conditions_hold = (conditions = [], timestamp) =>
  conditions.every((c) => condition_shape(c) === 'ok' && timestamp <= c.at)

// --- Causal structure ---

const is_owner = (key) => WRITE_LIST.includes(key)
const causal_past = (hash) => {
  const seen = new Set()
  const stack = [...entries.get(hash).next]
  while (stack.length) {
    const h = stack.pop()
    if (seen.has(h) || !entries.has(h)) continue
    seen.add(h)
    stack.push(...entries.get(h).next)
  }
  return seen
}
const multihash = (h) => CID.parse(h, base58btc).multihash.bytes
const compare_bytes = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}
const value_timestamp = (e) => e.payload.value?.timestamp ?? 0
// §4.4.2: clock.time DESC, timestamp DESC, entry.hash bytes ASC.
const current_first = (a, b) =>
  entries.get(b).clock.time - entries.get(a).clock.time ||
  value_timestamp(entries.get(b)) - value_timestamp(entries.get(a)) ||
  compare_bytes(multihash(a), multihash(b))

const covering_actions = (hash) => {
  const { payload } = entries.get(hash)
  const { value } = payload
  if (payload.op !== 'PUT' || !is_map(value)) return []
  switch (value.type) {
    case 'track': return ['library.append_track']
    case 'labels': return ['library.write_label']
    case 'about': return ['library.update_about']
    case 'capability': return ['library.grant_capability']
    default: return []
  }
}
// §3.5.6: a label record is one subject per pair; the filter must match them all.
const filter_subjects = (value) => {
  if (value.type !== 'labels') return [value]
  return [
    ...value.set.map(([track_id, label]) => ({ type: 'label', op: 'set', track_id, label })),
    ...value.unset.map(([track_id, label]) => ({ type: 'label', op: 'unset', track_id, label }))
  ]
}

const chain_of = (hash) => {
  const entry = entries.get(hash)
  return is_owner(entry.key) ? [hash] : [hash, ...chain_of(entry.payload.capability_id)]
}

// --- Verification (§4.2, §3.5.4, §3.5.9, §3.5.10) ---

const verify = (hash, check_signature) => {
  const entry = entries.get(hash)
  const { payload } = entry
  if (check_signature && !signature_valid(entry)) return 'signature'
  const expected_time = entry.next.length ? Math.max(...entry.next.map((h) => entries.get(h).clock.time)) + 1 : 1
  if (entry.clock.time !== expected_time) return 'clock'
  if (entry.next.length > 256 || entry.refs.length > 256) return 'fan-out'
  const library_type = LIBRARY_TYPE.get(entry.id)
  if ('capability_id' in payload && library_type !== 'recordstore') return 'capability_id outside recordstore'
  // §2.8.4: a version 1 Log or About envelope, or a Log DEL, from a write-list key merges with no effect.
  const v1_entry = library_type === 'recordstore' && is_owner(entry.key) &&
    (payload.op === 'DEL' ? payload.value?.type === 'log' : is_v1_envelope(payload.value))
  if (v1_entry) return null
  // §4.4.1: an undefined PUT type in a recordstore from a write-list key merges with no effect.
  if (library_type === 'labels' && payload.op === 'PUT' && !ADMITTED.labels.includes(payload.value?.type)) return 'not admitted'
  if (ADMITTED[library_type] && payload.op === 'DEL' && (library_type !== 'recordstore' || payload.value?.type !== 'track')) return 'not admitted'
  if (record_malformed(payload)) return 'malformed'
  if (is_owner(entry.key)) return null
  if (library_type !== 'recordstore') return 'not in write list'
  if (payload.op !== 'PUT' || typeof payload.capability_id !== 'string') return 'no capability_id'
  const past = causal_past(hash)
  const c1 = entries.get(payload.capability_id)
  if (!c1 || c1.payload.value?.type !== 'capability' || !past.has(payload.capability_id)) return 'capability not in causal past'
  if (!grantee_matches(c1.payload.value.grantee, entry.key)) return 'grantee mismatch'
  const chain = chain_of(payload.capability_id)
  if (chain.length > 8) return 'chain too long'
  // Step 6: the effective set computed over the causal past alone.
  if (effective_revocations(past).some((r) => chain.includes(entries.get(r).payload.value.revokes))) {
    return 'revoked in causal past'
  }
  if (payload.value.type === 'revocation') {
    const target = payload.value.revokes
    const in_scope = past.has(target) && entries.get(target).payload.value?.type === 'capability' &&
      chain_of(target).some((h) => entries.get(h).key === entry.key)
    return in_scope ? null : 'revocation out of scope'
  }
  const actions = covering_actions(hash)
  for (const [i, c] of chain.entries()) {
    const cap = entries.get(c).payload.value
    const up = i === 0 ? '' : ' up the chain'
    if (capability_shape(cap) === 'unknown' && extra_fields(cap, CAPABILITY_FIELDS)) return 'fails closed'
    if (!cap.actions.some((a) => actions.includes(a))) return 'action not granted' + up
    if (['track', 'labels', 'about'].includes(payload.value.type) &&
      !filter_subjects(payload.value).every((subject) => filter_matches(cap.filter, subject))) {
      return 'filter fails' + up
    }
    if (!conditions_hold(cap.conditions, payload.value.timestamp)) return 'condition fails' + up
  }
  return null
}

const merge_all = (check_signature) => {
  const accepted = new Set()
  const verdicts = new Map()
  for (const hash of [...entries.keys()].sort((a, b) => entries.get(a).clock.time - entries.get(b).clock.time)) {
    const reason = entries.get(hash).next.every((h) => accepted.has(h)) ? verify(hash, check_signature) : 'ancestor rejected'
    verdicts.set(hash, reason)
    if (reason === null) accepted.add(hash)
  }
  return { accepted, verdicts }
}

// §3.5.10: self-reference, inertness, and the effective revocation set.
const is_revocation = (h) => entries.get(h).payload.value?.type === 'revocation'
const self_referential = (h) =>
  is_revocation(h) && !is_owner(entries.get(h).key) && chain_of(entries.get(h).payload.capability_id).includes(entries.get(h).payload.value.revokes)
// The general rule, for writes and capability records; a revocation's
// effect is decided only by effective_revocations.
const is_inert = (hash, effective) => {
  const entry = entries.get(hash)
  if (is_owner(entry.key)) return false
  return chain_of(entry.payload.capability_id).some((c) =>
    effective.some((r) => entries.get(r).payload.value.revokes === c && !causal_past(r).has(hash)))
}
const effective_revocations = (accepted) => {
  const revocations = [...accepted].filter((h) => LIBRARY_TYPE.get(entries.get(h).id) === 'recordstore' && is_revocation(h))
  const effective = revocations.filter((h) => is_owner(entries.get(h).key))
  const delegated = revocations.filter((h) => !is_owner(entries.get(h).key)).sort((a, b) =>
    entries.get(a).clock.time - entries.get(b).clock.time ||
    value_timestamp(entries.get(a)) - value_timestamp(entries.get(b)) ||
    compare_bytes(multihash(a), multihash(b)))
  for (const r of delegated) if (!self_referential(r) && !is_inert(r, effective)) effective.push(r)
  return effective
}

// --- The vector ---

const expected = new Map()
const expect = (hash, verdict) => expected.set(hash, verdict)

const MIX = { type: 'prefix', field: 'label', prefix: 'mix/' }
const put_labels = (label, k, next, value, extra = {}) => append(label, { k, next, value, ...extra })

// Capability C and its revocation.
const C = append('C: k=2 may write mix/ labels until an expiry', {
  k: 1,
  value: build_capability({
    timestamp: T0,
    ...build_grant(K2, ['library.write_label']),
    filter: MIX,
    conditions: [{ type: 'expires_at', at: EXPIRES_AT }]
  })
})
expect(C, 'accept')
const W = put_labels('W: k=2 labels track A mix/friends under C', 2, [C], labels(T0 + 1000, [[TRACK_A, 'mix/friends']]), { capability_id: C })
expect(W, 'accept')
const R = append('R: owner revokes C, having seen W', { k: 1, next: [W], value: build_revocation(T0 + 2000, C) })
expect(R, 'accept')
expect(put_labels('k=2 label write under C, concurrent with R', 2, [W],
  labels(T0 + 2500, [[TRACK_B, 'mix/friends']]), { capability_id: C }), 'accept, inert')
expect(put_labels('k=2 label write under C with R in its causal past', 2, [R],
  labels(T0 + 3000, [[TRACK_B, 'mix/friends']]), { capability_id: C }), 'reject: revoked in causal past')

// One reject per check.
const under_c = (label, k, value, extra = {}) => put_labels(label, k, [C], value, { capability_id: C, ...extra })
expect(under_c('label write under C signed by k=3', 3, labels(T0 + 1000, [[TRACK_B, 'mix/friends']])), 'reject: grantee mismatch')
expect(under_c('label other under C', 2, labels(T0 + 1000, [[TRACK_B, 'other']])), 'reject: filter fails')
expect(under_c('mix/a and other in one record under C', 2, labels(T0 + 1000, [[TRACK_B, 'mix/a'], [TRACK_B, 'other']])), 'reject: filter fails')
expect(under_c('label write under C after the expiry', 2, labels(EXPIRES_AT + 1, [[TRACK_B, 'mix/friends']])), 'reject: condition fails')
expect(under_c('About PUT under C', 2, about(T0 + 1000), { key: ABOUT_KEY }), 'reject: action not granted')
expect(under_c('track PUT under C', 2, track(TRACK_B, T0 + 1000), { key: TRACK_B }), 'reject: action not granted')
expect(under_c('label write under C with a forged clock.time', 2, labels(T0 + 1000, [[TRACK_B, 'mix/friends']]), { time: 9 }), 'reject: clock')
expect(put_labels('label write citing C with C outside its causal past', 2, [],
  labels(T0 + 1000, [[TRACK_B, 'mix/friends']]), { capability_id: C }), 'reject: capability not in causal past')
expect(put_labels('label write by k=2 with no capability_id', 2, [C], labels(T0 + 1000, [[TRACK_B, 'mix/friends']])), 'reject: no capability_id')

// Shapes and fail-closed types.
expect(append('owner capability with no actions (malformed)', {
  k: 1, value: build_capability({ timestamp: T0 + 1, ...build_grant(K2, []) })
}), 'reject: malformed')
const fail_closed = (label, fields, timestamp) => {
  const cap = append(label, { k: 1, value: build_capability({ timestamp, ...fields }) })
  expect(cap, 'accept')
  return cap
}
const U = fail_closed('owner capability, filter not over an unknown node', {
  ...build_grant(K2, ['library.write_label']), filter: { type: 'not', filter: { type: 'regex', field: 'label', pattern: '^x' } }
}, T0 + 10)
expect(put_labels('label write under the unknown-filter capability', 2, [U],
  labels(T0 + 1000, [[TRACK_B, 'mix/friends']]), { capability_id: U }), 'reject: filter fails')
const UG = fail_closed('owner capability with an unknown grantee type', {
  grantee: { type: 'group', name: 'friends' }, actions: ['library.append_track']
}, T0 + 11)
expect(append('write under the unknown-grantee capability', {
  k: 2, next: [UG], key: TRACK_B, capability_id: UG, value: track(TRACK_B, T0 + 1000)
}), 'reject: grantee mismatch')
const UC = fail_closed('owner capability with an unknown condition type', {
  ...build_grant(K2, ['library.append_track']), conditions: [{ type: 'before_block', height: 1 }]
}, T0 + 12)
expect(append('write under the unknown-condition capability', {
  k: 2, next: [UC], key: TRACK_B, capability_id: UC, value: track(TRACK_B, T0 + 1000)
}), 'reject: condition fails')
expect(append('owner track PUT carrying capability_id (ignored)', {
  k: 1, next: [C], key: TRACK_B, capability_id: C, value: track(TRACK_B, T0 + 1000)
}), 'accept')
expect(append('listen by k=2 carrying capability_id, listens library', {
  k: 2, library: LISTENS, payload: { trackId: TRACK_A, address: LIBRARY, timestamp: T0 }, capability_id: C
}), 'reject: capability_id outside recordstore')
expect(append('owner link PUT carrying capability_id, identity library', {
  k: 1, library: IDENTITY, key: sha256_hex(LIBRARY), capability_id: C,
  value: { type: 'link', v: 1, timestamp: T0, address: LIBRARY }
}), 'reject: capability_id outside recordstore')
expect(append('owner label record carrying capability_id, labels library', {
  k: 1, library: LABELS, capability_id: C, value: labels(T0, [[TRACK_A, 'mix/friends']])
}), 'reject: capability_id outside recordstore')

// Label records (§2.5) and the labels library (§4.9).
const T = fail_closed('T: owner grants k=2 write_label', build_grant(K2, ['library.write_label']), T0 + 20)
const TL = put_labels('k=2 labels track T, which no library holds, under T', 2, [T],
  labels(T0 + 21, [[TRACK_T, 'a'], [TRACK_T, 'b']]), { capability_id: T })
expect(TL, 'accept')
expect(put_labels('k=2 unsets a and sets c on track T under T', 2, [TL],
  labels(T0 + 22, [[TRACK_T, 'c']], [[TRACK_T, 'a']]), { capability_id: T }), 'accept')
expect(append('owner label record with a mismatched key', {
  k: 1, key: sha256_hex('labels'), value: labels(T0 + 23, [[TRACK_T, 'a']])
}), 'reject: malformed')
const malformed_labels = [
  ['a pair in both set and unset', labels(T0 + 24, [[TRACK_T, 'a']], [[TRACK_T, 'a']])],
  ['no pairs', labels(T0 + 25)],
  ['a label not in NFC', labels(T0 + 26, [[TRACK_T, 'cafe\u0301']])],
  ['a label with a control character', labels(T0 + 27, [[TRACK_T, 'a\u0007']])],
  ['a label over 128 bytes', labels(T0 + 28, [[TRACK_T, 'x'.repeat(129)]])],
  ['an uppercase track id', labels(T0 + 29, [[TRACK_T.toUpperCase(), 'a']])]
]
for (const [what, value] of malformed_labels) expect(append(`owner label record with ${what}`, { k: 1, value }), 'reject: malformed')
expect(append('owner About PUT with a bio (malformed)', {
  k: 1, key: ABOUT_KEY, value: { ...about(T0 + 30), bio: 'x' }
}), 'reject: malformed')
expect(append('owner label record, labels library', {
  k: 1, library: LABELS, value: labels(T0 + 31, [[TRACK_A, 'lifestream-radio']])
}), 'accept')
expect(append('owner About PUT, labels library', { k: 1, library: LABELS, key: ABOUT_KEY, value: about(T0 + 32) }), 'accept')
expect(append('owner track PUT, labels library', { k: 1, library: LABELS, key: TRACK_A, value: track(TRACK_A, T0 + 33) }),
  'reject: not admitted')
expect(append('owner DEL, labels library', {
  k: 1, library: LABELS, op: 'DEL', key: TRACK_A, value: { type: 'track', timestamp: T0 + 34 }
}), 'reject: not admitted')
expect(append('owner DEL of an About record', {
  k: 1, op: 'DEL', key: ABOUT_KEY, value: { type: 'about', timestamp: T0 + 35 }
}), 'reject: not admitted')
// §2.8.4 version 1 entries, and §4.4.1 undefined types.
const V1_ABOUT = { id: sha256_hex(LIBRARY), timestamp: T0 + 37, v: 1, type: 'about', content: TRACK_CONTENT }
expect(append('owner version 1 About envelope', { k: 1, key: V1_ABOUT.id, value: V1_ABOUT }), 'accept')
expect(append('owner version 1 Log DEL', { k: 1, op: 'DEL', key: sha256_hex('linked'), value: { type: 'log', timestamp: T0 + 38 } }), 'accept')
expect(append('owner PUT of an undefined record type', { k: 1, value: { type: 'playlist', v: 1, timestamp: T0 + 39 } }), 'accept')
expect(append('k=2 version 1 About envelope under T', {
  k: 2, next: [T], key: V1_ABOUT.id, capability_id: T, value: { ...V1_ABOUT, timestamp: T0 + 40 }
}), 'reject: malformed')
expect(append('label record by k=2, labels library', {
  k: 2, library: LABELS, value: labels(T0 + 36, [[TRACK_A, 'a']])
}), 'reject: not in write list')

// Delegation.
const D = fail_closed('D: owner grants k=2 grant and append', build_grant(K2, ['library.grant_capability', 'library.append_track']), T0 + 30)
const D1 = append('D1: k=2 grants k=3 append_track under D', {
  k: 2, next: [D], capability_id: D,
  value: build_capability({ timestamp: T0 + 31, grantee: { type: 'key_set', keys: [K3] }, actions: ['library.append_track'] })
})
expect(D1, 'accept')
const DW = append('k=3 write under D1', { k: 3, next: [D1], key: TRACK_B, capability_id: D1, value: track(TRACK_B, T0 + 32) })
expect(DW, 'accept')
const D2 = append('D2: k=2 grants k=3 update_about under D', {
  k: 2, next: [D], capability_id: D, value: build_capability({ timestamp: T0 + 33, ...build_grant(K3, ['library.update_about']) })
})
expect(D2, 'accept')
expect(append('k=3 About PUT under D2, which D does not cover', {
  k: 3, next: [D2], key: ABOUT_KEY, capability_id: D2, value: about(T0 + 34)
}), 'reject: action not granted up the chain')
const DR = append('DR: k=2 revokes D1, which it issued', { k: 2, next: [DW], capability_id: D, value: build_revocation(T0 + 35, D1) })
expect(DR, 'accept')
expect(append('k=3 write under D1 with DR in its causal past', {
  k: 3, next: [DR], key: TRACK_B, capability_id: D1, value: track(TRACK_B, T0 + 36)
}), 'reject: revoked in causal past')
expect(append('k=3 write under D1 concurrent with DR', {
  k: 3, next: [DW], key: TRACK_B, capability_id: D1, value: track(TRACK_B, T0 + 38)
}), 'accept, inert')
expect(append('k=3 revokes D2, which it did not issue', {
  k: 3, next: [D1, D2], capability_id: D1, value: build_revocation(T0 + 37, D2)
}), 'reject: revocation out of scope')

const F = fail_closed('F: owner grants k=2 grant and write_label, mix/ only', {
  ...build_grant(K2, ['library.grant_capability', 'library.write_label']), filter: MIX
}, T0 + 40)
const F1 = append('F1: k=2 grants k=3 write_label under the filtered F', {
  k: 2, next: [F], capability_id: F, value: build_capability({ timestamp: T0 + 41, ...build_grant(K3, ['library.write_label']) })
})
expect(F1, 'accept')
expect(put_labels('k=3 unsets mix/friends under F1', 3, [F1], labels(T0 + 42, [], [[TRACK_B, 'mix/friends']]), { capability_id: F1 }), 'accept')
expect(put_labels('k=3 labels other under F1', 3, [F1], labels(T0 + 43, [[TRACK_B, 'other']]), { capability_id: F1 }),
  'reject: filter fails up the chain')

const E = fail_closed('E: owner grants k=2 grant and append', build_grant(K2, ['library.grant_capability', 'library.append_track']), T0 + 50)
const E1 = append('E1: k=2 grants k=3 append_track under E', {
  k: 2, next: [E], capability_id: E, value: build_capability({ timestamp: T0 + 51, ...build_grant(K3, ['library.append_track']) })
})
expect(E1, 'accept')
const RE = append('owner revokes E, the parent of E1', { k: 1, next: [E1], value: build_revocation(T0 + 52, E) })
expect(RE, 'accept')
expect(append('k=3 write under E1 after its parent is revoked', {
  k: 3, next: [RE], key: TRACK_B, capability_id: E1, value: track(TRACK_B, T0 + 53)
}), 'reject: revoked in causal past')

let G = fail_closed('G1: owner grants k=2 grant and append', build_grant(K2, ['library.grant_capability', 'library.append_track']), T0 + 60)
for (let i = 2; i <= 9; i++) {
  G = append(`G${i}: k=2 regrants to itself under G${i - 1}`, {
    k: 2, next: [G], capability_id: G,
    value: build_capability({ timestamp: T0 + 60 + i, ...build_grant(K2, ['library.grant_capability', 'library.append_track']) })
  })
  expect(G, 'accept')
}
expect(append('k=2 write under G9, a chain of 9', {
  k: 2, next: [G], key: TRACK_B, capability_id: G, value: track(TRACK_B, T0 + 70)
}), 'reject: chain too long')

const S1 = fail_closed('S1: owner grants k=2 grant and append', build_grant(K2, ['library.grant_capability', 'library.append_track']), T0 + 80)
const S2 = append('S2: k=2 grants itself append_track under S1', {
  k: 2, next: [S1], capability_id: S1, value: build_capability({ timestamp: T0 + 81, ...build_grant(K2, ['library.append_track']) })
})
expect(S2, 'accept')
const RS = append('k=2 revokes S2 citing S2 (self-reference)', { k: 2, next: [S2], capability_id: S2, value: build_revocation(T0 + 82, S2) })
expect(RS, 'accept, inert')
expect(append('k=2 write under S2 after the inert self-revocation', {
  k: 2, next: [RS], key: TRACK_B, capability_id: S2, value: track(TRACK_B, T0 + 83)
}), 'accept')

// Two interacting delegated revocations. k=2 holds H1 from the owner and
// issues H2 to k=3; k=3 issues E to k=4. RA (k=3 revokes E, citing H2)
// and RB (k=2 revokes H2) are concurrent, and RA has the lower clock.
// Step 2 makes RA effective first; RB withdraws H2 afterwards but does
// not undo RA. Y, a write under E in RB's past but not RA's, is inert
// only because RA is effective.
const H1 = fail_closed('H1: owner grants k=2 grant and append', build_grant(K2, ['library.grant_capability', 'library.append_track']), T0 + 90)
const H2 = append('H2: k=2 grants k=3 grant and append under H1', {
  k: 2, next: [H1], capability_id: H1, value: build_capability({ timestamp: T0 + 91, ...build_grant(K3, ['library.grant_capability', 'library.append_track']) })
})
expect(H2, 'accept')
const HE = append('E: k=3 grants k=4 append_track under H2', {
  k: 3, next: [H2], capability_id: H2, value: build_capability({ timestamp: T0 + 92, ...build_grant(K4, ['library.append_track']) })
})
expect(HE, 'accept')
const RA = append('RA: k=3 revokes E citing H2 (clock 4)', { k: 3, next: [HE], capability_id: H2, value: build_revocation(T0 + 93, HE) })
expect(RA, 'accept')
const HY = append('Y: k=4 write under E, concurrent with RA', {
  k: 4, next: [HE], key: TRACK_B, capability_id: HE, value: track(TRACK_B, T0 + 94)
})
expect(HY, 'accept, inert')
const HW = append('k=2 write under H1', { k: 2, next: [HE], key: TRACK_A, capability_id: H1, value: track(TRACK_A, T0 + 95) })
expect(HW, 'accept')
const RB = append('RB: k=2 revokes H2 (clock 5), concurrent with RA', {
  k: 2, next: [HW, HY], capability_id: H1, value: build_revocation(T0 + 96, H2)
})
expect(RB, 'accept')

// Signatures (§3.4.4, §3.5.4 step 1, §4.5 step 1): each forged entry is
// well formed and authorised but for its signature, so only the signature
// step rejects it, and an entry citing it falls as its descendant. None is
// named with the C:, W: or R: prefix the F13 generator looks entries up by.
expect(forge('owner track PUT signed over different content', {
  k: 1, key: TRACK_B, value: track(TRACK_B, T0 + 600)
}, (signed) => { signed.payload.value.content = compute_cid({ content: 'other' }) }), 'reject: signature')
const WIDE = forge('owner capability for k=2 write_label, widened to append_track after signing', {
  k: 1, value: build_capability({ timestamp: T0 + 601, ...build_grant(K2, ['library.write_label']) })
}, (signed) => { signed.payload.value.actions.push('library.append_track'); rekey(signed) })
expect(WIDE, 'reject: signature')
const wide_write = append('k=2 track PUT citing the widened capability', {
  k: 2, next: [WIDE], key: TRACK_B, capability_id: WIDE, value: track(TRACK_B, T0 + 602)
})
signature_cases.add(wide_write)
expect(wide_write, 'reject: ancestor rejected')
expect(forge('k=2 label write under F carrying a k=3 signature', {
  k: 2, signer: 3, next: [F], capability_id: F, value: labels(T0 + 603, [[TRACK_A, 'mix/signed']])
}, (signed) => { signed.key = K2 }), 'reject: signature')
expect(forge('k=2 label write under F relabelled within mix/ after signing', {
  k: 2, next: [F], capability_id: F, value: labels(T0 + 604, [[TRACK_A, 'mix/before']])
}, (signed) => { signed.payload.value.set = [[TRACK_A, 'mix/after']]; rekey(signed) }), 'reject: signature')
const REDATED = forge('k=2 grant of append_track to k=3 under D, re-dated after signing', {
  k: 2, next: [D], capability_id: D, value: build_capability({ timestamp: T0 + 605, ...build_grant(K3, ['library.append_track']) })
}, (signed) => { signed.payload.value.timestamp += 1; rekey(signed) })
expect(REDATED, 'reject: signature')
const redated_write = append('k=3 track PUT under the re-dated grant', {
  k: 3, next: [REDATED], key: TRACK_B, capability_id: REDATED, value: track(TRACK_B, T0 + 607)
})
signature_cases.add(redated_write)
expect(redated_write, 'reject: ancestor rejected')
const NAMED = fail_closed('owner grants k=2 append_track, named by an unsigned revocation', build_grant(K2, ['library.append_track']), T0 + 608)
expect(forge('owner revocation of that grant carrying the grant\'s signature', {
  k: 1, next: [NAMED], value: build_revocation(T0 + 609, NAMED)
}, (signed) => { signed.sig = entries.get(NAMED).sig }), 'reject: signature')
const named_write = append('k=2 track PUT under that grant, concurrent with its unsigned revocation', {
  k: 2, next: [NAMED], key: TRACK_B, capability_id: NAMED, value: track(TRACK_B, T0 + 610)
})
signature_cases.add(named_write)
expect(named_write, 'accept')

// Head fan-out (§4.2, §5.4.2 item 2).
const SP = fail_closed('SP: owner grants k=2 append_track', build_grant(K2, ['library.append_track']), T0 + 100)
const spam = []
for (let i = 0; i < 257; i++) {
  const id = sha256_hex(`spam-${i}`)
  spam.push(append(`spam ${i}`, { k: 2, next: [SP], key: id, capability_id: SP, value: track(id, T0 + 101 + i) }))
}
for (const h of spam) expect(h, 'accept')
const by_hash = [...spam].sort()
const O1 = append('owner append citing 256 of 257 heads', {
  k: 1, next: by_hash.slice(0, 256), key: sha256_hex('owner-1'), value: track(sha256_hex('owner-1'), T0 + 400)
})
expect(O1, 'accept')
const O2 = append('owner append citing the last spam head and O1', {
  k: 1, next: [by_hash[256], O1], key: sha256_hex('owner-2'), value: track(sha256_hex('owner-2'), T0 + 401)
})
expect(O2, 'accept')
expect(append('owner append citing all 257 heads', {
  k: 1, next: by_hash, key: sha256_hex('owner-3'), value: track(sha256_hex('owner-3'), T0 + 402)
}), 'reject: fan-out')

// --- Verdicts ---

const judge = (check_signature) => {
  const { accepted, verdicts } = merge_all(check_signature)
  const effective = effective_revocations(accepted)
  const verdict = (h) => {
    if (verdicts.get(h) !== null) return 'reject: ' + verdicts.get(h)
    const no_effect = is_revocation(h) && !is_owner(entries.get(h).key) ? !effective.includes(h) : is_inert(h, effective)
    return no_effect ? 'accept, inert' : 'accept'
  }
  return { accepted, effective, verdict }
}

// The mutation control: with the signature step off, every signature case
// must change verdict and no other case may, so the signature and nothing
// else decides them. Reports and exits without writing the vector.
if (SKIP_SIGNATURE_CHECK) {
  const checked = judge(true)
  const skipped = judge(false)
  console.log('=== F10 signature mutation control (signature step off) ===\n')
  let control_ok = true
  for (const hash of expected.keys()) {
    const [before, after] = [checked.verdict(hash), skipped.verdict(hash)]
    const flips = before !== after
    const ok = flips === signature_cases.has(hash)
    if (!ok) control_ok = false
    if (flips || !ok) console.log(`  ${ok ? 'FLIPS' : signature_cases.has(hash) ? 'FAIL, no flip' : 'FAIL, pre-existing case flips'}: ${label_of.get(hash)}: ${before} -> ${after}`)
  }
  console.log(`\n${signature_cases.size} signature cases. Control:`, control_ok ? 'PASS' : 'FAIL', '(no vector written)')
  process.exit(control_ok ? 0 : 1)
}

const { accepted, effective, verdict } = judge(true)

console.log('=== §3.5.5 – §3.5.10 Capability Vector ===\n')
console.log('Library (F3, owner k=1): ' + LIBRARY)
console.log('k=2: ' + K2)
console.log('k=3: ' + K3)
console.log('\nCapability id of C: ' + C)
console.log('W (write under C):  ' + W)
console.log('R (revokes C):      ' + R)
console.log('Signed dag-cbor bytes: C ' + encode(entries.get(C)).length + ', W ' + encode(entries.get(W)).length +
  ', R ' + encode(entries.get(R)).length)

console.log('\nVerdicts:')
let all_pass = true
let spam_ok = 0
for (const [hash, want] of expected) {
  const got = verdict(hash)
  const ok = got === want
  if (!ok) all_pass = false
  if (ok && label_of.get(hash).startsWith('spam ')) { spam_ok++; continue }
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${label_of.get(hash)} -> ${got}${ok ? '' : ` (expected ${want})`}`)
}
console.log(`  PASS: ${spam_ok} grantee spam entries -> accept`)
const extra = [
  ['every entry has an expected verdict', expected.size === entries.size],
  ['effective revocations are R, RE, DR, RA, and RB', effective.length === 5 && [R, RE, DR, RA, RB].every((h) => effective.includes(h))],
  ['RA is effective though the general inertness rule would make it inert', !causal_past(RB).has(RA) && entries.get(RB).payload.value.revokes === H2 && chain_of(H2).includes(H2)],
  ['fan-out branch converges to one head after O2', (() => {
    const branch = [...accepted].filter((h) => h === SP || causal_past(h).has(SP))
    const cited = new Set(branch.flatMap((h) => entries.get(h).next))
    const heads = branch.filter((h) => !cited.has(h))
    return heads.length === 1 && heads[0] === O2
  })()]
]
for (const [label, ok] of extra) {
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + ': ' + label)
  if (!ok) all_pass = false
}
console.log(`\n${expected.size} cases. Overall:`, all_pass ? 'PASS' : 'FAIL')
if (!all_pass) process.exit(1)

// Every case names one entry. The shared entry graph is the union of the
// cases' `signed` objects: deliver all of them (in case order), then each
// case's expected verdict is for its entry_hash.
const verdict_class = (v) => (v === 'accept' ? 'accept' : v === 'accept, inert' ? 'inert' : 'reject')
write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F10',
  description: 'Capability verdicts (§3.5.4 to §3.5.10, §4.2): each case names one entry of a shared graph and its receive-side verdict, accept, inert (merged, no effect) or reject. The graph is the union of every case\'s `signed` object, delivered in case order; library_type is the library kind the entry\'s id addresses. A revocation case also gives `effective`, whether it is in the §3.5.10 effective revocation set once the whole graph is merged.',
  cases: [...expected].map(([hash, want]) => ({
    name: label_of.get(hash),
    inputs: { entry_hash: hash, library_type: LIBRARY_TYPE.get(entries.get(hash).id), signed: entries.get(hash) },
    expected: is_revocation(hash) ? { verdict: verdict_class(want), effective: effective.includes(hash) } : { verdict: verdict_class(want) }
  }))
})
