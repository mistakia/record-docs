/**
 * Generate canonical network message vectors for spec §5.3.2 and §5.4.1.
 *
 * Covers wire-format claim sections: §5.3.2, §5.4.1.
 *
 * Two vectors:
 *
 *   1. Announcement (§5.3.2): { libraries, profiles } for the F3 library,
 *      carrying a signed About entry (§2.6) from that library and a signed
 *      profile entry (§4.8.2) from the F0 identity's identity library.
 *      Both are verified from the JSON alone: re-encoding each SignedEntry
 *      with dag-cbor recovers its entry hash and signed bytes.
 *
 *   2. Heads message (§5.4.1): {type: "heads", heads: [<entry.hash>]}.
 *
 * Test-only private key k=1. DO NOT USE for anything real.
 */

import { encode, code as dagCborCode } from '@ipld/dag-cbor'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { sha3_512 } from '@noble/hashes/sha3.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { create as digestCreate } from 'multiformats/hashes/digest'
import { base58btc } from 'multiformats/bases/base58'
import { write_vector_file } from './write-vector-file.mjs'

const SHA3_512_CODE = 0x14

const cid = (value) =>
  CID.createV1(dagCborCode, digestCreate(SHA3_512_CODE, sha3_512(encode(value)))).toString(base58btc)
const sha256_hex = (s) => bytesToHex(sha256(utf8ToBytes(s)))
const private_key = (k) => Uint8Array.from(Buffer.from(k.toString(16).padStart(64, '0'), 'hex'))
const public_key = (k) => bytesToHex(secp256k1.getPublicKey(private_key(k), true))
const derive_address = (key, library_type, discriminator) => {
  const wrapper = { params: { address: cid({ write: [key] }) }, type: 'static' }
  return `/record/${cid({ name: discriminator, type: library_type, accessController: cid(wrapper) })}/${discriminator}`
}

const K = public_key(1)
const LIBRARY = derive_address(K, 'recordstore', 'library')
const IDENTITY_LIBRARY = derive_address(K, 'identity', 'identity')
const WRITE_LIST = { [LIBRARY]: [K] }
const T0 = 1700000000000

// §3.4: sign dag-cbor(unsigned) with ECDSA/secp256k1 over SHA-256, DER.
const sign_entry = (library, payload) => {
  const unsigned = { id: library, payload, next: [], refs: [], v: 2, clock: { id: K, time: 1 } }
  const sig = secp256k1.Signature.fromBytes(secp256k1.sign(sha256(encode(unsigned)), private_key(1)), 'compact')
  return { ...unsigned, key: K, sig: bytesToHex(sig.toBytes('der')) }
}

const about_entry = sign_entry(LIBRARY, {
  op: 'PUT', key: sha256_hex('about'), value: { type: 'about', v: 1, timestamp: T0, name: 'Spec Fixtures Library' }
})
const profile_entry = sign_entry(IDENTITY_LIBRARY, {
  op: 'PUT', key: sha256_hex('profile'), value: { type: 'profile', v: 1, timestamp: T0, name: 'Test', bio: 'A fixture identity.' }
})

// §5.3.2 announcement.
const announcement = {
  libraries: [{ address: LIBRARY, about: about_entry }],
  profiles: [profile_entry]
}

// §5.4.1 heads message.
const heads_message = { type: 'heads', heads: [cid(about_entry)] }

// §5.3.2 trust checks, from the parsed JSON alone.
const verifies = (entry) => {
  const { key, sig, ...unsigned } = entry
  return secp256k1.verify(secp256k1.Signature.fromBytes(Buffer.from(sig, 'hex'), 'der').toBytes('compact'),
    sha256(encode(unsigned)), Buffer.from(key, 'hex'))
}
const parsed = JSON.parse(JSON.stringify(announcement))
const [library] = parsed.libraries
const [profile] = parsed.profiles

const announcement_json = JSON.stringify(announcement)
const heads_json = JSON.stringify(heads_message)
const SIZE_BOUND = 256 * 1024

console.log('=== §5.3.2 Announcement + §5.4.1 Heads Message ===\n')
console.log('Library: ' + LIBRARY)
console.log('About entry.hash:   ' + cid(about_entry))
console.log('Profile entry.hash: ' + cid(profile_entry))
console.log('Announcement JSON byte length: ' + Buffer.byteLength(announcement_json))
console.log('Heads message JSON: ' + heads_json)

const checks = [
  ['announcement JSON round-trip preserves structure', JSON.stringify(parsed) === announcement_json],
  ['the About entry hash is recovered from the JSON', cid(library.about) === cid(about_entry)],
  ['the profile entry hash is recovered from the JSON', cid(profile) === cid(profile_entry)],
  ['the About signature verifies from the JSON', verifies(library.about)],
  ['the profile signature verifies from the JSON', verifies(profile)],
  ['the About entry belongs to the announced library and a write-list signer', library.about.id === library.address &&
    WRITE_LIST[library.address].includes(library.about.key)],
  ['the profile entry is in the identity library derived from its key', profile.id === derive_address(profile.key, 'identity', 'identity')],
  ['the library has a single-key write list, so the profile is its owner\'s', WRITE_LIST[library.address].length === 1 &&
    WRITE_LIST[library.address][0] === profile.key],
  ['a tampered About name fails the signature', !verifies({ ...library.about, payload: { ...library.about.payload, value: { ...library.about.payload.value, name: 'x' } } })],
  ['heads message JSON round-trip', JSON.stringify(JSON.parse(heads_json)) === heads_json],
  [`announcement <= 256 KiB bound`, Buffer.byteLength(announcement_json) <= SIZE_BOUND],
  [`heads message <= 256 KiB bound`, Buffer.byteLength(heads_json) <= SIZE_BOUND]
]

// §5.3.2 trust checks on announced entries, one per case. An About entry
// counts only when its signature verifies, its id is the announced address,
// and its signer is in that library's write list; a profile only when its
// signature verifies and its id is the identity library of its own key.
const OTHER_LIBRARY = derive_address(K, 'recordstore', 'other')
const with_name = (entry, name) => ({ ...entry, payload: { ...entry.payload, value: { ...entry.payload.value, name } } })
const about_accepted = ({ address, write_list, entry }) => verifies(entry) && entry.id === address && write_list.includes(entry.key)
const profile_accepted = ({ entry }) => verifies(entry) && entry.id === derive_address(entry.key, 'identity', 'identity')
const announced_cases = [
  ['announced-about-verifies', 'about', about_entry, true],
  ['announced-about-tampered-ignored', 'about', with_name(about_entry, 'Mallory'), false],
  ['announced-about-other-library-ignored', 'about', sign_entry(OTHER_LIBRARY, about_entry.payload), false],
  ['announced-profile-verifies', 'profile', profile_entry, true],
  ['announced-profile-tampered-ignored', 'profile', with_name(profile_entry, 'Mallory'), false],
  ['announced-profile-outside-identity-library-ignored', 'profile', sign_entry(LIBRARY, profile_entry.payload), false]
].map(([name, kind, entry, want]) => ({
  name, kind, entry, want,
  inputs: kind === 'about' ? { kind, address: LIBRARY, write_list: WRITE_LIST[LIBRARY], entry } : { kind, entry }
}))
for (const c of announced_cases) {
  checks.push([`${c.name}: ${c.want ? 'accepted' : 'ignored'}`,
    (c.kind === 'about' ? about_accepted(c.inputs) : profile_accepted(c.inputs)) === c.want])
}

// §5.4.1 split: 6000 heads, each the CID of {head: i}, are over the bound in
// one message, so they split into batches, each within the bound, all but
// the last carrying incomplete: true, in order. An empty set is one message.
const HEAD_COUNT = 6000
const many_heads = Array.from({ length: HEAD_COUNT }, (_, head) => cid({ head }))
const split_heads = (heads) => {
  const messages = []
  let batch = []
  const size = (b, incomplete) => Buffer.byteLength(JSON.stringify(incomplete ? { type: 'heads', heads: b, incomplete: true } : { type: 'heads', heads: b }))
  for (const head of heads) {
    if (batch.length > 0 && size([...batch, head], true) > SIZE_BOUND) {
      messages.push(JSON.stringify({ type: 'heads', heads: batch, incomplete: true }))
      batch = []
    }
    batch.push(head)
  }
  messages.push(JSON.stringify({ type: 'heads', heads: batch }))
  return messages
}
const split = split_heads(many_heads)
const one_message_bytes = Buffer.byteLength(JSON.stringify({ type: 'heads', heads: many_heads }))
const minimum_message_count = Math.ceil(one_message_bytes / SIZE_BOUND)
checks.push(
  ['6000 heads exceed the bound in one message', one_message_bytes > SIZE_BOUND],
  ['the split messages each fit the bound', split.every((m) => Buffer.byteLength(m) <= SIZE_BOUND)],
  ['every split message but the last carries incomplete: true', split.slice(0, -1).every((m) => JSON.parse(m).incomplete === true) && !('incomplete' in JSON.parse(split.at(-1)))],
  ['the split messages carry the heads in order', JSON.stringify(split.flatMap((m) => JSON.parse(m).heads)) === JSON.stringify(many_heads)],
  ['the split uses at least the minimum message count', split.length >= minimum_message_count && split.length > 1]
)
const empty_heads_json = JSON.stringify({ type: 'heads', heads: [] })

console.log('\nVerifications:')
let all_pass = true
for (const [label, ok] of checks) {
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + ': ' + label)
  if (!ok) all_pass = false
}
console.log('\nOverall:', all_pass ? 'PASS' : 'FAIL')
if (!all_pass) process.exit(1)

write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F6',
  description: 'Network messages: the announcement (§5.3.2) and the heads message (§5.4.1), as UTF-8 JSON. `heads-split-6000` gives a heads set by rule and expects the properties every split of it must have (the split points are the sender\'s choice). An `announced-*` case gives one announced SignedEntry (`kind` about, with the announced address and its write list, or profile) and expects whether the §5.3.2 trust checks accept it; an ignored entry leaves the rest of the announcement in force.',
  cases: [
    {
      name: 'announcement',
      inputs: { message: announcement },
      expected: {
        json: announcement_json,
        byte_length: Buffer.byteLength(announcement_json),
        about_entry_hash: cid(about_entry),
        profile_entry_hash: cid(profile_entry)
      }
    },
    { name: 'heads', inputs: { message: heads_message }, expected: { json: heads_json, byte_length: Buffer.byteLength(heads_json) } },
    { name: 'heads-empty', inputs: { message: { type: 'heads', heads: [] } }, expected: { json: empty_heads_json, byte_length: Buffer.byteLength(empty_heads_json) } },
    {
      name: 'heads-split-6000',
      inputs: { head_count: HEAD_COUNT, head_rule: 'heads[i] is the content CID (§2.3.1) of the dag-cbor map {"head": i}', first_head: many_heads[0], last_head: many_heads.at(-1) },
      expected: {
        one_message_byte_length: one_message_bytes,
        max_message_byte_length: SIZE_BOUND,
        minimum_message_count,
        incomplete_on_all_but_last: true,
        concatenated_heads_equal_input: true
      }
    },
    ...announced_cases.map(({ name, inputs, want }) => ({ name, inputs, expected: { accepted: want } }))
  ]
})
