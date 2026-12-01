/**
 * Shared construction helpers for generators that build signed log entries:
 * dag-cbor CID derivation, test-key secp256k1 signing (§3.4), the static
 * access-controller chain that derives a library address (§3.5.1), and the
 * capability, revocation and grant record shapes (§3.5.5 to §3.5.8).
 *
 * Test-only private keys are the scalars k=1, 2, 3 and so on. DO NOT USE for
 * anything real.
 */

import { encode, code as dag_cbor_code } from '@ipld/dag-cbor'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { sha3_512 } from '@noble/hashes/sha3.js'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { CID } from 'multiformats/cid'
import { create as digest_create } from 'multiformats/hashes/digest'
import { base58btc } from 'multiformats/bases/base58'

const SHA3_512_CODE = 0x14

// The base58btc CIDv1 of a value's dag-cbor encoding, with a sha3-512 multihash.
export const compute_cid = (value) =>
  CID.createV1(dag_cbor_code, digest_create(SHA3_512_CODE, sha3_512(encode(value)))).toString(base58btc)

export const sha256_hex = (input) => bytesToHex(sha256(typeof input === 'string' ? utf8ToBytes(input) : input))

export const derive_private_key = (scalar) => Uint8Array.from(Buffer.from(scalar.toString(16).padStart(64, '0'), 'hex'))
export const derive_public_key = (scalar) => bytesToHex(secp256k1.getPublicKey(derive_private_key(scalar), true))

// §3.5.1: a library address derives from the owner key through a static
// access-controller chain.
export const derive_library_address = (key, library_type, discriminator) => {
  const wrapper = { params: { address: compute_cid({ write: [key] }) }, type: 'static' }
  return `/record/${compute_cid({ name: discriminator, type: library_type, accessController: compute_cid(wrapper) })}/${discriminator}`
}

// §3.4: sign dag-cbor(unsigned) with ECDSA/secp256k1 over SHA-256, DER.
export const sign_entry = (unsigned, scalar) => {
  const signature = secp256k1.Signature.fromBytes(secp256k1.sign(sha256(encode(unsigned)), derive_private_key(scalar)), 'compact')
  const signed = { ...unsigned, key: derive_public_key(scalar), sig: bytesToHex(signature.toBytes('der')) }
  return { signed, bytes: encode(signed), hash: compute_cid(signed) }
}

// §3.4.4: the signature verifies under `key` over the entry without `key`
// and `sig`, signed as sign_entry signs, and is lowercase hex of strict DER
// with s at most half the curve order. noble's DER parser is strict, and
// lowS rejects a high-S signature rather than normalizing it.
const LOWERCASE_HEX = /^(?:[0-9a-f]{2})+$/

export const signature_valid = (signed) => {
  const { key, sig, ...unsigned } = signed
  if (!LOWERCASE_HEX.test(sig)) return false
  try {
    return secp256k1.verify(hexToBytes(sig), sha256(encode(unsigned)), hexToBytes(key), { format: 'der', lowS: true })
  } catch {
    return false
  }
}

export const build_capability = (fields) => ({ type: 'capability', v: 1, ...fields })
export const build_revocation = (timestamp, revokes) => ({ type: 'revocation', v: 1, timestamp, revokes })
export const build_grant = (key, actions, extra = {}) => ({ grantee: { type: 'key', key }, actions, ...extra })

// The base58btc CID of a block's bytes exactly as received, canonical or not:
// the hash a receiver reports for a block it rejects before decoding.
export const compute_block_cid = (bytes) =>
  CID.createV1(dag_cbor_code, digest_create(SHA3_512_CODE, sha3_512(bytes))).toString(base58btc)

export const encode_block = (value) => encode(value)

// §2.5, §2.6: a label or access record's key is sha256 of its dag-cbor value,
// the About record's is sha256("about").
export const record_key = (value) => sha256_hex(encode(value))
export const ABOUT_KEY = sha256_hex('about')

// §3.5.1 chain objects from hand-written values, so a case can break one
// link. Defaults build the static chain derive_library_address derives;
// address_name lets the address name differ from the manifest's.
export const build_ac_chain_blocks = ({
  name = 'library',
  type = 'recordstore',
  write_keys = [],
  write_list = { write: write_keys },
  wrapper = (address) => ({ params: { address }, type: 'static' }),
  manifest = (accessController) => ({ name, type, accessController }),
  address_name = name
}) => {
  const write_list_bytes = encode(write_list)
  const wrapper_bytes = encode(wrapper(compute_block_cid(write_list_bytes)))
  const manifest_bytes = encode(manifest(compute_block_cid(wrapper_bytes)))
  return {
    address: `/record/${compute_block_cid(manifest_bytes)}/${address_name}`,
    type,
    blocks: { write_list: write_list_bytes, wrapper: wrapper_bytes, manifest: manifest_bytes }
  }
}

// Signs arbitrary fields over the §4.1.1 defaults (v 2, empty next and refs),
// to forge the malformed or hostile entries a remote peer could send.
export const sign_raw_entry = (fields, scalar) => sign_entry({ v: 2, next: [], refs: [], ...fields }, scalar)

// §2.2 track envelope PUT: id is sha256 of the fingerprint, content the CID
// of a stand-in payload object.
export const build_track_put = ({ fingerprint = 'AQADtEmSaImS', content = { n: 0 }, timestamp, extras = {} }) => {
  const id = sha256_hex(fingerprint)
  return { op: 'PUT', key: id, value: { id, timestamp, v: 1, type: 'track', content: compute_cid(content), ...extras } }
}

export const build_labels_put = ({ set = [], unset = [], timestamp, extras = {} }) => {
  const value = { type: 'labels', v: 1, timestamp, set, unset, ...extras }
  return { op: 'PUT', key: record_key(value), value }
}

// A dag-cbor item head: major type, argument, and where the head ends.
const cbor_head = (bytes, offset) => {
  const major = bytes[offset] >> 5
  const info = bytes[offset] & 0x1f
  if (info < 24) return { major, length: info, cursor: offset + 1 }
  if (info > 27) throw new Error(`unsupported CBOR additional info ${info}`)
  const size = 1 << (info - 24)
  let length = 0
  for (let index = 0; index < size; index++) length = length * 256 + bytes[offset + 1 + index]
  return { major, length, cursor: offset + 1 + size }
}

// End offset of the dag-cbor item starting at offset (definite lengths only).
const cbor_item_end = (bytes, offset) => {
  const head = cbor_head(bytes, offset)
  const { major, length } = head
  let { cursor } = head
  if (major === 2 || major === 3) return cursor + length
  if (major === 4 || major === 5) {
    for (let index = 0; index < (major === 5 ? 2 * length : length); index++) cursor = cbor_item_end(bytes, cursor)
    return cursor
  }
  if (major === 6) return cbor_item_end(bytes, cursor)
  return cursor
}

// A dag-cbor map's bytes with its first two entries swapped: every byte kept,
// keys out of canonical order (§2.1).
export const swap_first_two_map_entries = (bytes) => {
  const header_end = cbor_head(bytes, 0).cursor
  const first_end = cbor_item_end(bytes, cbor_item_end(bytes, header_end))
  const second_end = cbor_item_end(bytes, cbor_item_end(bytes, first_end))
  return Uint8Array.from([...bytes.subarray(0, header_end), ...bytes.subarray(first_end, second_end), ...bytes.subarray(header_end, first_end), ...bytes.subarray(second_end)])
}
