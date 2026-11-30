/**
 * Generate the current-state resolution vector for spec §4.4.2.
 *
 * Covers wire-format claim sections: §4.4.2.
 *
 * Constructs a contrived three-entry race set sharing one envelope.id
 * and applies the ordering rule:
 *
 *   (clock.time DESC, envelope.timestamp DESC, entry.hash ASC)
 *
 * where entry.hash comparison is performed on the raw multihash bytes
 * of the CID (NOT the base58btc string) per §4.4.2.
 *
 * The three entries are deliberately constructed to:
 *   - Entry A loses on clock.time (5 vs 7).
 *   - Entries B and C tie on (clock.time=7, timestamp=200); the hash
 *     ASC tiebreak decides between them.
 *
 * Verifies:
 *   - The winner emitted by the rule matches a by-hand application.
 *   - Swapping the two non-winner entries in the input does not
 *     change the winner (ordering rule is total).
 */

import { encode, code as dagCborCode } from '@ipld/dag-cbor'
import { sha3_512 } from '@noble/hashes/sha3.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { create as digestCreate } from 'multiformats/hashes/digest'
import { base58btc } from 'multiformats/bases/base58'
import { write_vector_file } from './write-vector-file.mjs'
import { compute_cid, derive_library_address, derive_public_key, sha256_hex, sign_entry } from './signed-entry-builder.mjs'

const SHA3_512_CODE = 0x14
const SHARED_ENVELOPE_ID = 'cd24f44d2ee1fb5dba99a6cac74f0398f5a909f3341688d19ea59926c8ef693f'
const LIBRARY_ID = '/record/zdpuAqyy2yLfTpevS4pxfVadSmS14oRNAXMvnAYet9zKwSqZc/library'
const TEST_PUBKEY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'

function buildEntry({ tag, clockTime, envTimestamp, contentSuffix }) {
  // Sig + key are placeholders here — content-state resolution does not
  // depend on signature validity, only on hash, clock, and timestamp.
  const signed = {
    id: LIBRARY_ID,
    payload: {
      op: 'PUT',
      key: SHARED_ENVELOPE_ID,
      value: {
        id: SHARED_ENVELOPE_ID,
        timestamp: envTimestamp,
        v: 1,
        type: 'track',
        content: 'zBwWX5GSt1YAYJYortZ4HSkWHD2JsDLjMmo5piYyZfgPqYiNMDEdPGcGLxjmt6nhmPApErDew6eVBdGECYtF6W73kZ1d' + contentSuffix
      }
    },
    next: [],
    refs: [],
    v: 2,
    clock: { id: TEST_PUBKEY, time: clockTime },
    key: TEST_PUBKEY,
    sig: '00' + tag.charCodeAt(0).toString(16).padStart(2, '0')
  }
  const cbor = encode(signed)
  const digest = sha3_512(cbor)
  const mh = digestCreate(SHA3_512_CODE, digest)
  const cid = CID.createV1(dagCborCode, mh)
  return {
    tag,
    signed,
    envTimestamp,
    clockTime,
    hashStr: cid.toString(base58btc),
    multihashBytes: cid.multihash.bytes,
    digest
  }
}

const A = buildEntry({ tag: 'A', clockTime: 5, envTimestamp: 300, contentSuffix: 'a' })
const B = buildEntry({ tag: 'B', clockTime: 7, envTimestamp: 200, contentSuffix: 'b' })
const C = buildEntry({ tag: 'C', clockTime: 7, envTimestamp: 200, contentSuffix: 'c' })

// §4.4.2: (clock.time DESC, envelope.timestamp DESC, entry.hash ASC)
// Compare hashes by raw multihash bytes (not base58btc string).
function cmpMhBytes(a, b) {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}
function compare(e1, e2) {
  if (e1.clockTime !== e2.clockTime) return e2.clockTime - e1.clockTime
  if (e1.envTimestamp !== e2.envTimestamp) return e2.envTimestamp - e1.envTimestamp
  return cmpMhBytes(e1.multihashBytes, e2.multihashBytes) // ASC
}
function pickWinner(set) {
  return [...set].sort(compare)[0]
}

console.log('=== §4.4.2 Current-State Resolution Vector ===\n')
for (const e of [A, B, C]) {
  console.log(
    `Entry ${e.tag}: clock.time=${e.clockTime} envelope.timestamp=${e.envTimestamp}`
  )
  console.log('  entry.hash (base58btc CIDv1):')
  console.log('    ' + e.hashStr)
  console.log('  multihash bytes (hex prefix 16B): ' + bytesToHex(e.multihashBytes.slice(0, 16)) + '...')
}

const winner = pickWinner([A, B, C])
console.log('\nWinner under (clock.time DESC, timestamp DESC, hash ASC): Entry ' + winner.tag)
console.log('  entry.hash: ' + winner.hashStr)

// By-hand application of the rule.
// Step 1: clock.time DESC — A=5, B=7, C=7. A is eliminated.
// Step 2: B and C tie on clock=7, timestamp=200. Hash ASC decides.
const cmpBC = cmpMhBytes(B.multihashBytes, C.multihashBytes)
const handWinnerTag = cmpBC < 0 ? 'B' : 'C'
console.log('\nBy-hand application:')
console.log('  Step 1 (clock.time): A=5, B=7, C=7 — A eliminated')
console.log('  Step 2 (timestamp ties): B=C=200 — hash ASC tiebreaks')
console.log('  Step 3 (hash ASC on raw multihash): B-multihash ' + (cmpBC < 0 ? '<' : '>') + ' C-multihash')
console.log('  Hand winner: Entry ' + handWinnerTag)

const check1 = winner.tag === handWinnerTag

// Totality check: swap the two non-winner entries; winner must not change.
const nonWinners = [A, B, C].filter((e) => e.tag !== winner.tag)
const swapped = [nonWinners[1], winner, nonWinners[0]]
const swappedWinner = pickWinner(swapped)
const check2 = swappedWinner.tag === winner.tag

console.log('\nVerifications:')
console.log('  ' + (check1 ? 'PASS' : 'FAIL') + ': script winner matches hand-applied rule')
console.log('  ' + (check2 ? 'PASS' : 'FAIL') + ': swapping non-winners does not change winner (rule is total)')

if (!check1 || !check2) process.exit(1)

// --- Pure current-state cases (§4.4.2, §4.5) over signed entries ---
//
// Each case is one state key, an envelope key or a label pair, and the
// entries that touch it; the entries are inputs to resolution only, not a
// valid DAG (§4.2 clock verification is entry-acceptance-vector.json's).
const LIBRARY = derive_library_address(derive_public_key(1), 'recordstore', 'library')
const RACE_KEY = sha256_hex('race-fingerprint')
const multihash_of = (hash) => CID.parse(hash, base58btc).multihash.bytes
const signed_case_entry = (name, k, { time, payload, next = [] }) => {
  const { signed, hash } = sign_entry({ id: LIBRARY, payload, next, refs: [], v: 2, clock: { id: derive_public_key(k), time } }, k)
  return { name, signed, hash }
}
const track_put = (timestamp, n) => ({
  op: 'PUT', key: RACE_KEY, value: { id: RACE_KEY, timestamp, v: 1, type: 'track', content: compute_cid({ n }) }
})
const track_del = (timestamp) => ({ op: 'DEL', key: RACE_KEY, value: { type: 'track', timestamp } })
const labels_put = (set, unset) => {
  const value = { type: 'labels', v: 1, timestamp: 1, set: set.map((l) => [RACE_KEY, l]), unset: unset.map((l) => [RACE_KEY, l]) }
  return { op: 'PUT', key: sha256_hex(encode(value)), value }
}

const touches = (state_key, { signed: { payload } }) => state_key.envelope_key !== undefined
  ? payload.key === state_key.envelope_key
  : payload.value?.type === 'labels' && [...payload.value.set, ...payload.value.unset].some(([t, l]) => t === state_key.label_pair[0] && l === state_key.label_pair[1])
const resolve = (state_key, entries) => {
  const order = (a, b) => b.signed.clock.time - a.signed.clock.time ||
    b.signed.payload.value.timestamp - a.signed.payload.value.timestamp ||
    cmpMhBytes(multihash_of(a.hash), multihash_of(b.hash))
  const winner = entries.filter((e) => touches(state_key, e)).sort(order)[0]
  const live = state_key.envelope_key !== undefined
    ? winner.signed.payload.op === 'PUT'
    : winner.signed.payload.value.set.some(([t, l]) => t === state_key.label_pair[0] && l === state_key.label_pair[1])
  return { winner, live }
}

const later_clock = signed_case_entry('later clock.time', 1, { time: 2, payload: track_put(100, 0) })
const earlier_clock = signed_case_entry('earlier clock.time, later timestamp', 1, { time: 1, payload: track_put(999, 0) })
const later_timestamp = signed_case_entry('same clock.time, later timestamp', 2, { time: 2, payload: track_put(200, 0) })
const tie = signed_case_entry('same clock.time and timestamp', 3, { time: 2, payload: track_put(200, 1) })
const put = signed_case_entry('PUT', 1, { time: 1, payload: track_put(1, 0) })
const del = signed_case_entry('DEL citing the PUT', 1, { time: 2, payload: track_del(2), next: [put.hash] })
const newer = signed_case_entry('newer PUT', 1, { time: 5, payload: track_put(5, 1) })
const older_put = signed_case_entry('older PUT, later timestamp', 2, { time: 2, payload: track_put(9, 2) })
const older_del = signed_case_entry('older DEL, later timestamp', 2, { time: 3, payload: track_del(9) })
const alice_labels = signed_case_entry('k=1 sets mix/a and shared', 1, { time: 1, payload: labels_put(['mix/a', 'shared'], []) })
const bob_labels = signed_case_entry('k=2 sets mix/b and unsets shared', 2, { time: 1, payload: labels_put(['mix/b'], ['shared']) })
const [lower_tie] = [later_timestamp, tie].sort((a, b) => cmpMhBytes(multihash_of(a.hash), multihash_of(b.hash)))
const [lower_label] = [alice_labels, bob_labels].sort((a, b) => cmpMhBytes(multihash_of(a.hash), multihash_of(b.hash)))

const envelope = { envelope_key: RACE_KEY }
const pair = (label) => ({ label_pair: [RACE_KEY, label] })
const signed_cases = [
  { name: 'clock-time-orders-first', state_key: envelope, entries: [earlier_clock, later_clock], want: [later_clock, true] },
  { name: 'timestamp-breaks-clock-tie', state_key: envelope, entries: [later_clock, later_timestamp], want: [later_timestamp, true] },
  { name: 'entry-hash-breaks-full-tie', state_key: envelope, entries: [later_timestamp, tie], want: [lower_tie, true] },
  { name: 'entry-hash-breaks-full-tie-reversed', state_key: envelope, entries: [tie, later_timestamp], want: [lower_tie, true] },
  { name: 'del-tombstones-put', state_key: envelope, entries: [put, del], want: [del, false] },
  { name: 'older-put-and-del-no-effect', state_key: envelope, entries: [newer, older_put, older_del], want: [newer, true] },
  { name: 'concurrent-labels-pair-shared', state_key: pair('shared'), entries: [alice_labels, bob_labels], want: [lower_label, lower_label === alice_labels] },
  { name: 'concurrent-labels-pair-mix-a', state_key: pair('mix/a'), entries: [alice_labels, bob_labels], want: [alice_labels, true] },
  { name: 'concurrent-labels-pair-mix-b', state_key: pair('mix/b'), entries: [alice_labels, bob_labels], want: [bob_labels, true] }
]
let signed_pass = true
for (const c of signed_cases) {
  const { winner, live } = resolve(c.state_key, c.entries)
  const ok = winner === c.want[0] && live === c.want[1]
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + `: ${c.name} resolves to ${winner.name}, ${live ? 'live' : 'not live'}`)
  if (!ok) signed_pass = false
}
// For real sha3-512 CIDs the base58btc strings sort as the raw multihash
// bytes do; the cases pin the outcome of the raw-byte rule.
const string_order_agrees = (lower_tie.hash < (lower_tie === tie ? later_timestamp : tie).hash)
console.log('  ' + (string_order_agrees ? 'PASS' : 'FAIL') + ': base58btc string order agrees with raw multihash order on the tied pair')
if (!signed_pass || !string_order_agrees) process.exit(1)

const as_input = (e) => ({ name: 'Entry ' + e.tag, entry_hash: e.hashStr, signed: e.signed })
const as_signed_input = (e) => ({ name: e.name, entry_hash: e.hash, signed: e.signed })
write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F5',
  description: 'Current-state resolution (§4.4.2, §4.5): each case gives one state key, an envelope key or a (track id, label) pair, and the entries that may touch it; among the entries that touch it the winner is first under (clock.time DESC, timestamp DESC, entry.hash ASC on raw multihash bytes), where timestamp is the payload value\'s. `live` is whether the winner leaves the key in effect: a PUT for an envelope key, a label record setting the pair for a label pair. The race cases carry placeholder signatures; the rest are signed with test keys k=1 to 3. The entries are resolution inputs only, not a DAG that would pass §4.2 clock verification.',
  cases: [
    ...[
      { name: 'race-in-order', set: [A, B, C] },
      { name: 'race-swapped-non-winners', set: swapped }
    ].map(({ name, set }) => ({
      name,
      inputs: { state_key: { envelope_key: SHARED_ENVELOPE_ID }, entries: set.map(as_input) },
      expected: { winner_entry_hash: pickWinner(set).hashStr, live: true }
    })),
    ...signed_cases.map(({ name, state_key, entries, want }) => ({
      name,
      inputs: { state_key, entries: entries.map(as_signed_input) },
      expected: { winner_entry_hash: want[0].hash, live: want[1] }
    }))
  ]
})
