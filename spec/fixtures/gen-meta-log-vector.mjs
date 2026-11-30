/**
 * Generate the identity library (meta-log) entry vector for spec §4.8.
 *
 * Covers wire-format claim sections: §4.8.1, §4.8.2.
 *
 * Signs a ten-entry chain into the F0 test identity's identity library
 * (§3.6.2), each entry a §4.1.1 signed object whose payload carries an
 * inline §4.8.2 record:
 *   1. library PUT — the F3 own library
 *   2. link PUT    — the k=2 test identity's "library" library, alias "friend"
 *   3. pin PUT     — the §6.2.4 audio CID, in canonical form (CIDv1 base32)
 *   4. link DEL    — unlinks entry 2's address
 *   5-7. library PUT, link PUT, link DEL of a second own library, with a
 *      §3.6.1 random discriminator: the library and link records share a
 *      key, and the link DEL leaves the library record a PUT, since state
 *      is per (type, key)
 *   8-9. library DEL of the second library, then a stray library PUT:
 *      retirement is terminal (§4.8.3), so it stays retired
 *   10. profile PUT — name, bio and avatar
 * Then resolves current state, rejects malformed records (a pin whose cid
 * is not canonical, a link whose alias exceeds 128 bytes, a profile DEL, a
 * profile avatar that is a URL, a profile name over 128 bytes), and accepts
 * a profile with an undefined field and a profile of a later version.
 *
 * Test-only private keys k=1 and k=2. DO NOT USE for anything real.
 */

import { decode } from '@ipld/dag-cbor'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { base32 } from 'multiformats/bases/base32'
import { base58btc } from 'multiformats/bases/base58'
import { write_vector_file } from './write-vector-file.mjs'
import { compute_cid, derive_library_address, derive_public_key, sha256_hex, sign_entry } from './signed-entry-builder.mjs'


const K = derive_public_key(1)
const IDENTITY_LIBRARY = derive_library_address(K, 'identity', 'identity')
const OWN_LIBRARY = derive_library_address(K, 'recordstore', 'library')
const FRIEND_LIBRARY = derive_library_address(derive_public_key(2), 'recordstore', 'library')
const SECOND_LIBRARY = derive_library_address(K, 'recordstore', 'q4ht7nxk2mzv6wrd3pjc5bfgya')
// §4.8.2 canonical pin form: CIDv1, base32. The §6.2.4 audio CID, stored
// in content.hash as base58btc, is the same CID.
const canonical_cid = (s) => CID.parse(s, s.startsWith('z') ? base58btc : undefined).toV1().toString(base32)
const AUDIO_CID = canonical_cid('zb2rhWrAP3dch4trZWGArAEEN8mqFPhsQ2Jojbedxdq8MtCgH')
const T0 = 1700000000000

const operations = [
  { op: 'PUT', key: sha256_hex(OWN_LIBRARY), value: { type: 'library', v: 1, timestamp: T0, address: OWN_LIBRARY } },
  { op: 'PUT', key: sha256_hex(FRIEND_LIBRARY), value: { type: 'link', v: 1, timestamp: T0 + 1, address: FRIEND_LIBRARY, alias: 'friend' } },
  { op: 'PUT', key: sha256_hex(AUDIO_CID), value: { type: 'pin', v: 1, timestamp: T0 + 2, cid: AUDIO_CID } },
  { op: 'DEL', key: sha256_hex(FRIEND_LIBRARY), value: { type: 'link', timestamp: T0 + 3 } },
  { op: 'PUT', key: sha256_hex(SECOND_LIBRARY), value: { type: 'library', v: 1, timestamp: T0 + 4, address: SECOND_LIBRARY } },
  { op: 'PUT', key: sha256_hex(SECOND_LIBRARY), value: { type: 'link', v: 1, timestamp: T0 + 5, address: SECOND_LIBRARY } },
  { op: 'DEL', key: sha256_hex(SECOND_LIBRARY), value: { type: 'link', timestamp: T0 + 6 } },
  { op: 'DEL', key: sha256_hex(SECOND_LIBRARY), value: { type: 'library', timestamp: T0 + 7 } },
  { op: 'PUT', key: sha256_hex(SECOND_LIBRARY), value: { type: 'library', v: 1, timestamp: T0 + 8, address: SECOND_LIBRARY } },
  { op: 'PUT', key: sha256_hex('profile'), value: { type: 'profile', v: 1, timestamp: T0 + 9, name: 'Test', bio: 'A fixture identity.', avatar: AUDIO_CID } }
]

const entries = []
for (const [i, payload] of operations.entries()) {
  const unsigned = {
    id: IDENTITY_LIBRARY,
    payload,
    next: entries.length ? [entries[entries.length - 1].hash] : [],
    refs: [],
    v: 2,
    clock: { id: K, time: i + 1 }
  }
  entries.push(sign_entry(unsigned, 1))
}

console.log('=== §4.8 Identity Library Entry Vector ===\n')
console.log('Identity library address (§3.6.2):')
console.log('  ' + IDENTITY_LIBRARY)
for (const [i, e] of entries.entries()) {
  const { op, key, value } = e.signed.payload
  console.log(`\nEntry ${i + 1}: ${op} ${value.type} (clock.time ${e.signed.clock.time})`)
  console.log('  key: ' + key)
  console.log('  signed dag-cbor bytes: ' + e.bytes.length)
  console.log('  entry.hash: ' + e.hash)
}

// §4.8.2 current state per (type, key), by §4.4.2 order; a library
// record with any DEL is retired for good (§4.8.3).
const resolve_state = (upto) => {
  const current = new Map()
  const retired = new Set()
  for (const e of entries.slice(0, upto)) {
    const { op, key, value } = e.signed.payload
    const slot = `${value.type}:${key}`
    const prior = current.get(slot)
    if (!prior || e.signed.clock.time > prior.signed.clock.time) current.set(slot, e)
    if (value.type === 'library' && op === 'DEL') retired.add(key)
  }
  return (type, key) => (type === 'library' && retired.has(key) ? 'retired' : current.get(`${type}:${key}`)?.signed.payload.op)
}
const state = resolve_state(entries.length)
const before_retire = resolve_state(7)

// §4.8.2 shape check for the records this version defines.
const is_address = (a) => typeof a === 'string' && /^\/record\/[^/]+\/[0-9a-zA-Z-]*$/.test(a)
const well_formed = ({ op, key, value }) => {
  const only = (keys) => Object.keys(value).every((k) => keys.includes(k))
  if (op === 'DEL') return value.type !== 'profile' && only(['type', 'timestamp']) && Number.isSafeInteger(value.timestamp)
  // A profile of a later version is an unknown record: merged, no effect (§4.8.2).
  if (value.type === 'profile' && Number.isSafeInteger(value.v) && value.v > 1) return true
  if (value.v !== 1 || !Number.isSafeInteger(value.timestamp)) return false
  switch (value.type) {
    case 'library': return only(['type', 'v', 'timestamp', 'address']) && is_address(value.address) && key === sha256_hex(value.address)
    case 'link': return only(['type', 'v', 'timestamp', 'address', 'alias']) && is_address(value.address) &&
      key === sha256_hex(value.address) && (value.alias === undefined || utf8ToBytes(value.alias).length <= 128)
    case 'pin': return only(['type', 'v', 'timestamp', 'cid']) && typeof value.cid === 'string' &&
      canonical_cid(value.cid) === value.cid && key === sha256_hex(value.cid)
    // Undefined profile fields are ignored, not rejected (§4.8.2).
    case 'profile': return key === sha256_hex('profile') &&
      (value.name === undefined || (typeof value.name === 'string' && value.name.length > 0 && utf8ToBytes(value.name).length <= 128)) &&
      (value.bio === undefined || (typeof value.bio === 'string' && utf8ToBytes(value.bio).length <= 1024)) &&
      (value.avatar === undefined || (typeof value.avatar === 'string' && /^b[a-z2-7]+$/.test(value.avatar) && canonical_cid(value.avatar) === value.avatar))
    default: return true
  }
}
const base58_pin = 'zb2rhWrAP3dch4trZWGArAEEN8mqFPhsQ2Jojbedxdq8MtCgH'
const malformed = [
  ['pin whose cid is not canonical', { op: 'PUT', key: sha256_hex(base58_pin), value: { type: 'pin', v: 1, timestamp: T0, cid: base58_pin } }],
  ['link whose alias exceeds 128 bytes', { op: 'PUT', key: sha256_hex(FRIEND_LIBRARY), value: { type: 'link', v: 1, timestamp: T0, address: FRIEND_LIBRARY, alias: 'x'.repeat(129) } }],
  ['profile DEL', { op: 'DEL', key: sha256_hex('profile'), value: { type: 'profile', timestamp: T0 } }],
  ['profile avatar that is a URL', { op: 'PUT', key: sha256_hex('profile'), value: { type: 'profile', v: 1, timestamp: T0, avatar: 'https://example.com/a.png' } }],
  ['profile name over 128 bytes', { op: 'PUT', key: sha256_hex('profile'), value: { type: 'profile', v: 1, timestamp: T0, name: 'x'.repeat(129) } }]
]
const tolerated = [
  ['profile with an undefined field', { op: 'PUT', key: sha256_hex('profile'), value: { type: 'profile', v: 1, timestamp: T0, name: 'Test', pronouns: 'they' } }],
  ['profile of a later version', { op: 'PUT', key: sha256_hex('profile'), value: { type: 'profile', v: 2, timestamp: T0, display: { name: 'Test' } } }]
]

console.log('\nCanonical pin cid: ' + AUDIO_CID)
console.log('\nCurrent state:')
for (const [label, type, address] of [['library', 'library', OWN_LIBRARY], ['link (friend)', 'link', FRIEND_LIBRARY],
  ['library (second)', 'library', SECOND_LIBRARY], ['link (second)', 'link', SECOND_LIBRARY]]) {
  console.log(`  ${label}: ${state(type, sha256_hex(address))}`)
}
console.log(`  pin: ${state('pin', sha256_hex(AUDIO_CID))}`)
console.log(`  profile: ${state('profile', sha256_hex('profile'))}`)

const checks = [
  ['every entry signs into the identity library address', entries.every((e) => e.signed.id === IDENTITY_LIBRARY)],
  ['every entry decodes back to its signed object', entries.every((e) => compute_cid(decode(e.bytes)) === e.hash)],
  ['records are inline: no envelope content CID', entries.every((e) => !('content' in e.signed.payload.value))],
  ['every chained record is well formed', entries.every((e) => well_formed(e.signed.payload))],
  ['pin cid equals the §6.2.4 base32 form', AUDIO_CID === 'bafkreiadbncfqhr7bpdxib72v44vrxtyvfnsk6yuow7quzo4jjo7iwtvbi'],
  ['the canonical form of the canonical pin cid is itself', canonical_cid(AUDIO_CID) === AUDIO_CID],
  ['own library record is a current PUT', state('library', sha256_hex(OWN_LIBRARY)) === 'PUT'],
  ['friend link is unlinked by the later DEL', state('link', sha256_hex(FRIEND_LIBRARY)) === 'DEL'],
  ['pin record is a current PUT', state('pin', sha256_hex(AUDIO_CID)) === 'PUT'],
  ['second link DEL leaves the second library record a PUT (per type, key)', before_retire('library', sha256_hex(SECOND_LIBRARY)) === 'PUT' && before_retire('link', sha256_hex(SECOND_LIBRARY)) === 'DEL'],
  ['profile record is a current PUT', state('profile', sha256_hex('profile')) === 'PUT'],
  ['second library stays retired after a later library PUT', state('library', sha256_hex(SECOND_LIBRARY)) === 'retired'],
  ...malformed.map(([label, payload]) => [`reject: ${label}`, !well_formed(payload)]),
  ...tolerated.map(([label, payload]) => [`accept, no rejection: ${label}`, well_formed(payload)]),
  ['entries chain through next', entries.every((e, i) => i === 0 || e.signed.next[0] === entries[i - 1].hash)]
]

console.log('\nStructural checks:')
let all_pass = true
for (const [label, ok] of checks) {
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + ': ' + label)
  if (!ok) all_pass = false
}
console.log('\nOverall:', all_pass ? 'PASS' : 'FAIL')
if (!all_pass) process.exit(1)

const state_of = (resolve, type, address_or_key, hashed = true) => resolve(type, hashed ? sha256_hex(address_or_key) : address_or_key)
write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F9',
  description: 'Identity library records (§4.8): a ten-entry chain and its current state per (type, key) with terminal library retirement, then the canonical CIDv1 base32 form of an audio cid a pin keys on (`pin key:` cases), then malformed records that are rejected and tolerated records that are accepted, each a payload with expected `well_formed`.',
  cases: [
    {
      name: 'identity-library-chain',
      inputs: { library: IDENTITY_LIBRARY, entries: entries.map((e) => ({ entry_hash: e.hash, signed: e.signed })) },
      expected: {
        current_state: [
          ['library', OWN_LIBRARY], ['link', FRIEND_LIBRARY], ['library', SECOND_LIBRARY], ['link', SECOND_LIBRARY], ['pin', AUDIO_CID], ['profile', 'profile']
        ].map(([type, source]) => ({ type, key: sha256_hex(source), state: state_of(state, type, source) })),
        state_before_second_library_retired: ['library', 'link'].map((type) => ({ type, key: sha256_hex(SECOND_LIBRARY), state: state_of(before_retire, type, SECOND_LIBRARY) }))
      }
    },
    ...[base58_pin, AUDIO_CID].map((cid, index) => ({
      name: index === 0 ? 'pin key: canonical form of a base58btc audio cid' : 'pin key: canonical form of a canonical cid',
      inputs: { cid },
      expected: { canonical_cid: canonical_cid(cid), pin_key: sha256_hex(canonical_cid(cid)) }
    })),
    ...malformed.map(([name, payload]) => ({ name: 'reject: ' + name, inputs: { payload }, expected: { well_formed: well_formed(payload) } })),
    ...tolerated.map(([name, payload]) => ({ name: 'accept: ' + name, inputs: { payload }, expected: { well_formed: well_formed(payload) } }))
  ]
})
