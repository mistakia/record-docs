/**
 * Generate the content-CID derivation vector for spec §2.3.1.
 *
 * Covers wire-format claim sections: §2.1, §2.3.1.
 *
 * Pipeline: { hello: "world" } → canonical dag-cbor → sha3-512 → CIDv1
 * (dag-cbor codec 0x71) → base58btc.
 *
 * The expected CID string is embedded in §2.3.1; this generator regenerates
 * it from scratch so any drift between encoder, hasher, or codec choice
 * surfaces as a non-equal CID rather than silent divergence.
 */

import { encode } from '@ipld/dag-cbor'
import { sha3_512 } from '@noble/hashes/sha3.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import * as dagCbor from '@ipld/dag-cbor'
import { create as digestCreate } from 'multiformats/hashes/digest'
import { sha256 } from '@noble/hashes/sha2.js'
import { base32 } from 'multiformats/bases/base32'
import { write_vector_file } from './write-vector-file.mjs'

const EXPECTED_HEX = 'a16568656c6c6f65776f726c64'
const EXPECTED_CID =
  'zBwWX8pQhjGaQLy57vXmwHUBxxMDeft5dzud3gari9HqUpFFzqEqfLLspwfCw7k9YSNz59f5JWJZnqP8eN8SDHwEEwrFk'

const payload = { hello: 'world' }
const cbor = encode(payload)
const cborHex = bytesToHex(cbor)

if (cborHex !== EXPECTED_HEX) {
  console.error(`FAIL: dag-cbor bytes mismatch\n  expected: ${EXPECTED_HEX}\n  actual:   ${cborHex}`)
  process.exit(1)
}

const digest = sha3_512(cbor)

// Multihash code for sha3-512 is 0x14.
const SHA3_512_CODE = 0x14
const mh = digestCreate(SHA3_512_CODE, digest)

const cid = CID.createV1(dagCbor.code, mh)
const cidStr = cid.toString() // base58btc requires explicit encoder; default is base32 (b prefix)

import { base58btc } from 'multiformats/bases/base58'
const cidStrB58 = cid.toString(base58btc)

console.log('=== §2.3.1 Content CID Vector ===\n')
console.log('Input payload:')
console.log('  { "hello": "world" }')
console.log('\ndag-cbor bytes (hex, ' + cbor.length + ' bytes):')
console.log('  ' + cborHex)
console.log('\nsha3-512 digest (hex):')
console.log('  ' + bytesToHex(digest))
console.log('\nCIDv1 (dag-cbor codec 0x71, sha3-512 0x14), base58btc:')
console.log('  ' + cidStrB58)
console.log('\nDefault CID.toString() (base32 sanity, prefix b):')
console.log('  ' + cidStr)

const match = cidStrB58 === EXPECTED_CID
console.log('\nVerification (matches §2.3.1 embedded CID):', match ? 'PASS' : 'FAIL')
if (!match) {
  console.error(`  expected: ${EXPECTED_CID}\n  actual:   ${cidStrB58}`)
  process.exit(1)
}

// §2.3.1 sha256 helper, and two CID strings that are not §2.1 content CIDs:
// the same CID in base32, and a sha2-256 CID as legacy libraries carry.
const SHA256_HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const sha256Hello = bytesToHex(sha256(new TextEncoder().encode('hello')))
const LEGACY_SHA2_CID = 'zdpuAqyy2yLfTpevS4pxfVadSmS14oRNAXMvnAYet9zKwSqZc'
// A content CID is base58btc ('z'), CIDv1, dag-cbor codec, sha3-512 multihash.
const isContentCid = (s) => {
  if (!s.startsWith('z')) return false
  const parsed = CID.parse(s, base58btc)
  return parsed.version === 1 && parsed.code === dagCbor.code && parsed.multihash.code === SHA3_512_CODE && parsed.multihash.size === 64
}
const base32Form = cid.toString(base32)
const cidChecks = [
  ['sha256("hello") matches §2.3.1', sha256Hello === SHA256_HELLO],
  ['the hello-world CID is a content CID', isContentCid(cidStrB58)],
  ['its base32 form is not', !isContentCid(base32Form)],
  ['a sha2-256 CID is not', !isContentCid(LEGACY_SHA2_CID)]
]
for (const [label, ok] of cidChecks) console.log('  ' + (ok ? 'PASS' : 'FAIL') + ': ' + label)
if (cidChecks.some(([, ok]) => !ok)) process.exit(1)

write_vector_file({
  generator_url: import.meta.url,
  fixture_id: 'F1',
  description: 'Content CID (§2.1, §2.3.1): dag-cbor, sha3-512, CIDv1 dag-cbor codec, base58btc. A `value` case expects its bytes, digest and CID; the `utf8` case expects its sha256; a `cid` case expects whether the string is a §2.1 content CID.',
  cases: [
    { name: 'hello-world', inputs: { value: payload }, expected: { cbor_hex: cborHex, sha3_512_hex: bytesToHex(digest), cid: cidStrB58 } },
    { name: 'sha256-hello', inputs: { utf8: 'hello' }, expected: { sha256_hex: sha256Hello } },
    { name: 'base32-cid-is-not-content-cid', inputs: { cid: base32Form }, expected: { valid_content_cid: false } },
    { name: 'sha2-256-cid-is-not-content-cid', inputs: { cid: LEGACY_SHA2_CID }, expected: { valid_content_cid: false } }
  ]
})
