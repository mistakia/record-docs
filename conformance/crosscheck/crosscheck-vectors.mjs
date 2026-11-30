// Cross-check every vector file in spec/fixtures/vectors/ against record-node.
//
// Proves that an independent implementation, record-node's dist/ functions,
// computes what each vector expects, case by case, so a generator bug cannot
// hide behind a generator that only agrees with itself. Every vector file
// must have a checker below; one with none fails the run.
//
// Usage: RECORD_NODE_DIR=<record-node checkout> node conformance/crosscheck/crosscheck-vectors.mjs [vectors dir]
//   RECORD_NODE_DIR needs dist/ and node_modules (bun install --frozen-lockfile --ignore-scripts).
//   The vectors dir defaults to spec/fixtures/vectors/. audio-pipeline-smoke runs the full
//   pipeline only when ffmpeg 7.1.1 and fpcalc 1.5.1 are on PATH, else its flags and pins.
// Prints one line per file and exits non-zero on any disagreement.

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = resolve(HERE, '../../spec/fixtures')
const RECORD_NODE_DIR = process.env.RECORD_NODE_DIR
if (!RECORD_NODE_DIR) {
  console.error('RECORD_NODE_DIR is not set: point it at a record-node checkout with dist/ and node_modules')
  process.exit(2)
}
for (const needed of ['dist', 'node_modules']) {
  if (!existsSync(join(RECORD_NODE_DIR, needed))) {
    console.error(`RECORD_NODE_DIR ${RECORD_NODE_DIR} has no ${needed}/`)
    process.exit(2)
  }
}
const vectors_dir = resolve(process.argv[2] ?? join(FIXTURES, 'vectors'))

// record-node resolves its #-imports only inside the package, so its dist
// files are imported by path.
const load = (relative) => import(pathToFileURL(resolve(RECORD_NODE_DIR, 'dist', relative)).href)
const { merge_entries } = await load('oplog/merge.js')
const { create_oplog } = await load('oplog/dag.js')
const { resolve_current_state } = await load('oplog/current-state.js')
const { identity_library_state } = await load('oplog/identity-library.js')
const { resolve_ac_chain } = await load('access-control/resolve.js')
const { hash_signed_entry } = await load('entry/signed.js')
const { validate_operation, is_labels_put, is_envelope_operation } = await load('entry/operations.js')
const { label_state_key, applies_label, build_about_record, ABOUT_KEY } = await load('entry/records.js')
const { canonical_cid, identity_record_key } = await load('entry/identity-record.js')
const { build_track_envelope } = await load('entry/envelope.js')
const { decode_payload, validate_track_content } = await load('entry/payload.js')
const { compute_track_id } = await load('entry/id.js')
const { encode_canonical } = await load('encoding/canonical-bytes.js')
const { compute_cid, compute_cid_string, is_protocol_cid } = await load('encoding/cid.js')
const { sha256_hex } = await load('encoding/sha256.js')
const { assert_payload_size } = await load('encoding/size-bounds.js')
const { build_ac_chain, derive_library_address, parse_library_address } = await load('encoding/library-address.js')
const { sign_entry, signing_digest, unsigned_fields } = await load('identity/signing.js')
const { compressed_pubkey_from_private } = await load('identity/key-pair.js')
const { verify_entry_signature } = await load('identity/verification.js')
const { NETWORK_MESSAGE_MAX_BYTES, encode_heads_batches, encode_announcement, announced_entry } = await load('replication/messages.js')
const { verify_announced_library, verify_announced_profile } = await load('replication/announcement.js')
const { import_unixfs_file, format_cid } = await load('fabric/block.js')
const { FPCALC_ARGS, compute_fingerprint, decode_fingerprint, is_degenerate_fingerprint } = await load('ingest/fingerprint.js')
const { STRIP_ARGS, strip_tags } = await load('ingest/tag-strip.js')
const { PINNED_FFMPEG_VERSION, PINNED_FPCALC_VERSION, verify_toolchain } = await load('ingest/toolchain.js')

const hex = (bytes) => Buffer.from(bytes).toString('hex')
const bytes_of = (value) => Uint8Array.from(Buffer.from(value, 'hex'))
const sha256_bytes_hex = (bytes) => createHash('sha256').update(bytes).digest('hex')
const attempt = (run) => { try { return run() } catch (error) { return { error: error.message } } }
const throws = (run) => 'error' in (attempt(run) ?? {})
const OWNER = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const library_type_of = (address) => {
  const kind = address.split('/').at(-1)
  return kind === 'library' ? 'recordstore' : kind
}
const chain_for = (address, type = library_type_of(address)) => Object.freeze({ address, name: address, type, write_list: Object.freeze([OWNER]) })
const block_store_of = (objects) => {
  const blocks = new Map(objects.map(({ cid, bytes }) => [cid, bytes]))
  return { get: async (cid) => blocks.get(cid), put: async () => {} }
}
// Whether a chain whose write list names key resolves: a non-compressed key is refused.
const chain_resolves = async ({ key, type, name }) => {
  const { address, write_list, wrapper, manifest } = build_ac_chain({ name, type, write_keys: [key] })
  try {
    await resolve_ac_chain({ library_address: address, block_store: block_store_of([write_list, wrapper, manifest]) })
    return true
  } catch {
    return false
  }
}

// Each checker returns [{ name, expected, actual }] for its file.
const checkers = {
  // F3: the three chain objects of a single-key static-AC library, and its address.
  'ac-chain-vector.json': ({ cases }) => cases.map(({ name, inputs, expected }) => {
    const chain = build_ac_chain({ name: inputs.name, type: inputs.library_type, write_keys: [inputs.public_key_hex] })
    return {
      name, expected, actual: {
        write_list_cbor_hex: hex(chain.write_list.bytes), write_list_cid: chain.write_list.cid,
        wrapper_cbor_hex: hex(chain.wrapper.bytes), wrapper_cid: chain.wrapper.cid,
        manifest_cbor_hex: hex(chain.manifest.bytes), manifest_cid: chain.manifest.cid,
        address: chain.address
      }
    }
  }),

  // F7: flag arrays and pins always; the pipeline itself with the pinned toolchain.
  'audio-pipeline-smoke.json': async ({ cases }) => {
    const neutral = new Set(['-y', '-hide_banner', '-nostdin'])
    // Flags that do not shape the output: overwrite, banner, stdin, log level.
    const shaping = (flags) => flags.filter((flag, index) => !neutral.has(flag) && flag !== '-loglevel' && flags[index - 1] !== '-loglevel')
    let toolchain
    try {
      toolchain = await verify_toolchain()
    } catch (error) {
      checkers['audio-pipeline-smoke.json'].mode = `flags and pins only: ${error.message.split('\n')[0]}`
    }
    if (toolchain) checkers['audio-pipeline-smoke.json'].mode = `full pipeline, ffmpeg ${toolchain.ffmpeg_version}, fpcalc ${toolchain.fpcalc_version}`
    const results = []
    for (const { name, inputs, expected } of cases) {
      results.push({
        name: `${name} flags and pins`,
        expected: { toolchain: inputs.toolchain, fpcalc_flags: inputs.fpcalc_flags, tag_strip_flags: shaping(inputs.tag_strip_flags) },
        actual: { toolchain: { ffmpeg: PINNED_FFMPEG_VERSION, fpcalc: PINNED_FPCALC_VERSION }, fpcalc_flags: [...FPCALC_ARGS], tag_strip_flags: shaping([...STRIP_ARGS]) }
      })
      if (!toolchain) continue
      const near = join(dirname(vectors_dir), inputs.source_file)
      const source = existsSync(near) ? near : join(FIXTURES, inputs.source_file)
      const scratch = mkdtempSync(join(tmpdir(), 'crosscheck-audio-'))
      try {
        const stripped = join(scratch, `stripped${source.slice(source.lastIndexOf('.'))}`)
        const fingerprint = await compute_fingerprint({ file_path: source, toolchain })
        await strip_tags({ input_path: source, output_path: stripped, toolchain })
        results.push({
          name, expected, actual: {
            source_sha256: sha256_bytes_hex(readFileSync(source)),
            fingerprint,
            track_id: compute_track_id(fingerprint),
            stripped_audio_sha256: sha256_bytes_hex(readFileSync(stripped)),
            audio_cid: await import_unixfs_file({ source: stripped, put: async () => {} })
          }
        })
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
    return results
  },

  // F10: deliver the union graph one entry at a time in case order, one oplog per library.
  'capability-vector.json': ({ cases }) => {
    const oplogs = new Map()
    const results = []
    for (const { name, inputs } of cases) {
      const address = inputs.signed.id
      if (!oplogs.has(address)) oplogs.set(address, create_oplog({ chain: chain_for(address, inputs.library_type) }))
      const hashed = hash_signed_entry(inputs.signed)
      if (hashed.hash !== inputs.entry_hash) results.push({ name: `${name} entry hash`, expected: inputs.entry_hash, actual: hashed.hash })
      merge_entries({ oplog: oplogs.get(address), blocks: [hashed.bytes] })
    }
    for (const { name, inputs, expected } of cases) {
      const oplog = oplogs.get(inputs.signed.id)
      const verdict = !oplog.entries.has(inputs.entry_hash) ? 'reject' : oplog.inert.has(inputs.entry_hash) ? 'inert' : 'accept'
      const actual = { verdict }
      if ('effective' in expected) actual.effective = oplog.effective.has(inputs.entry_hash)
      results.push({ name, expected, actual })
    }
    return results
  },

  // F1: canonical bytes, sha3-512 digest and CID; sha256 of UTF-8; §2.1 CID recognition.
  'content-cid-vector.json': ({ cases }) => cases.map(({ name, inputs, expected }) => {
    if ('value' in inputs) {
      const bytes = encode_canonical(inputs.value)
      return { name, expected, actual: { cbor_hex: hex(bytes), sha3_512_hex: hex(compute_cid(bytes).multihash.digest), cid: compute_cid_string(bytes) } }
    }
    if ('utf8' in inputs) return { name, expected, actual: { sha256_hex: sha256_hex(inputs.utf8) } }
    return { name, expected, actual: { valid_content_cid: is_protocol_cid(inputs.cid) } }
  }),

  // F5: resolve the state key over the entries that touch it, as dag.js keys them.
  'current-state-vector.json': ({ cases }) => cases.map(({ name, inputs, expected }) => ({
    name, expected, actual: attempt(() => {
      const target = inputs.state_key.envelope_key ?? label_state_key(inputs.state_key.label_pair)
      const touching = []
      for (const { entry_hash, signed } of inputs.entries) {
        const hashed = hash_signed_entry(signed)
        if (hashed.hash !== entry_hash) throw new Error(`entry hash ${hashed.hash} differs from ${entry_hash}`)
        const operation = validate_operation({ payload: signed.payload, library_type: library_type_of(signed.id), write_list_signer: signed.key === OWNER })
        const keys = is_labels_put(operation)
          ? [...operation.value.set, ...operation.value.unset].map(label_state_key)
          : is_envelope_operation(operation) ? [operation.key] : []
        if (keys.includes(target)) touching.push({ ...hashed, operation })
      }
      const winner = resolve_current_state(touching)
      const live = inputs.state_key.label_pair === undefined
        ? winner.operation.op === 'PUT'
        : winner.operation.value.set.some((pair) => label_state_key(pair) === target)
      return { winner_entry_hash: winner.hash, live }
    })
  })),

  // F13: resolve each run's chain from its blocks, merge its batches, compare verdicts and state.
  'entry-acceptance-vector.json': async ({ cases }) => {
    const observe = async ({ library_address, chain_blocks, entry_batches }) => {
      const objects = chain_blocks.map((value) => ({ cid: compute_cid_string(bytes_of(value)), bytes: bytes_of(value) }))
      let chain
      try {
        chain = await resolve_ac_chain({ library_address, block_store: block_store_of(objects) })
      } catch {
        return { library: 'refused' }
      }
      if (entry_batches.length === 0) return { library: 'opened', note: 'no entries delivered' }
      const oplog = create_oplog({ chain })
      const delivered = new Set()
      for (const batch of entry_batches) {
        const blocks = batch.map(bytes_of)
        for (const block of blocks) delivered.add(compute_cid_string(block))
        merge_entries({ oplog, blocks })
      }
      const present = [...oplog.entries.keys()]
      return {
        library: 'opened',
        accepted: present.filter((hash) => !oplog.inert.has(hash)).sort(),
        inert: present.filter((hash) => oplog.inert.has(hash)).sort(),
        rejected: [...delivered].filter((hash) => !oplog.entries.has(hash)).sort(),
        current_state: Object.fromEntries([...oplog.current].map(([key, { hash }]) => [key, hash]).sort(([a], [b]) => (a < b ? -1 : 1)))
      }
    }
    const results = []
    for (const { name, inputs, expected } of cases) {
      for (const [index, run] of inputs.runs.entries()) results.push({ name: `${name} run ${index}`, expected: expected.runs[index], actual: await observe(run) })
    }
    return results
  },

  // F2: track payload, content CID, envelope; About record; payload validation; size bound.
  'envelope-vector.json': ({ cases }) => cases.map(({ name, inputs, expected }) => {
    if ('payload' in inputs) {
      const payload = encode_canonical(inputs.payload)
      const content_cid = compute_cid_string(payload)
      const id = compute_track_id(inputs.id_source)
      const envelope = build_track_envelope({ id, content_cid, timestamp: inputs.timestamp })
      return { name, expected, actual: { payload_cbor_hex: hex(payload), content_cid, envelope_id: id, envelope_cbor_hex: hex(encode_canonical(envelope)) } }
    }
    if ('record' in inputs) {
      const record = build_about_record({ name: inputs.record.name, timestamp: inputs.record.timestamp })
      return { name, expected, actual: { record_cbor_hex: hex(encode_canonical(record)), operation_key: ABOUT_KEY } }
    }
    if ('payload_cbor_hex' in inputs) {
      return { name, expected, actual: { valid: !throws(() => validate_track_content(decode_payload(bytes_of(inputs.payload_cbor_hex)))) } }
    }
    const bytes = encode_canonical({ blob: 'x'.repeat(inputs.blob_length) })
    return { name, expected, actual: { cbor_length: bytes.length, valid: !throws(() => assert_payload_size(bytes)) } }
  }),

  // F11: decode counts, degenerate verdict, track id. A fingerprint the decoder
  // refuses (the empty string) rejects the ingest, so it reads as degenerate.
  'fingerprint-vector.json': ({ cases }) => cases.map(({ name, inputs: { fingerprint }, expected }) => {
    const values = attempt(() => decode_fingerprint(fingerprint)).values ?? []
    const counts = new Map()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    const degenerate = attempt(() => is_degenerate_fingerprint(fingerprint))
    return {
      name, expected, actual: {
        degenerate: typeof degenerate === 'boolean' ? degenerate : true,
        track_id: fingerprint === '' ? null : compute_track_id(fingerprint),
        value_count: values.length,
        distinct_count: counts.size,
        most_common_count: Math.max(0, ...counts.values())
      }
    }
  }),

  // F12: merge the label entries and read each pair's current state.
  'label-vector.json': ({ cases }) => cases.map(({ name, inputs, expected }) => {
    const oplog = create_oplog({ chain: chain_for(inputs.library) })
    const { rejected } = merge_entries({ oplog, blocks: inputs.entries.map(({ signed }) => hash_signed_entry(signed).bytes) })
    const name_of = new Map(inputs.entries.map((entry) => [entry.entry_hash, entry.name]))
    const label_state = [...oplog.current]
      .filter(([key]) => key.startsWith('label:'))
      .map(([key, { operation }]) => {
        const [, track_id, ...label] = key.split(':')
        return { track_id, label: label.join(':'), applied: applies_label(operation.value, key) }
      })
      .sort((a, b) => (`${a.track_id}\n${a.label}` < `${b.track_id}\n${b.label}` ? -1 : 1))
    // The vector's E3a/E3b tie is on the (B, y) pair; its winner is that pair's current entry.
    const tie = expected.label_state.find(({ label }) => label === 'y')
    const tie_winner = tie && name_of.get(oplog.current.get(label_state_key([tie.track_id, tie.label]))?.hash)
    return { name, expected, actual: rejected.length > 0 ? { rejected: rejected.map(({ hash }) => name_of.get(hash)) } : { label_state, tie_winner } }
  }),

  // F8: derivation, key refusal via chain resolution, address parsing.
  'library-address-vector.json': async ({ cases }) => {
    const results = []
    for (const { name, inputs, expected } of cases) {
      let actual
      if ('library_type' in inputs) {
        const chain = build_ac_chain({ name: inputs.discriminator, type: inputs.library_type, write_keys: [inputs.public_key_hex] })
        const address = derive_library_address({ key: inputs.public_key_hex, type: inputs.library_type, discriminator: inputs.discriminator })
        actual = { write_list_cid: chain.write_list.cid, wrapper_cid: chain.wrapper.cid, manifest_cid: chain.manifest.cid, address }
      } else if ('public_key_hex' in inputs) {
        actual = { valid: await chain_resolves({ key: inputs.public_key_hex, type: 'recordstore', name: 'library' }) }
      } else {
        const parsed = attempt(() => parse_library_address(inputs.address))
        actual = 'error' in parsed ? { valid: false } : { valid: true, ...parsed }
      }
      results.push({ name, expected, actual })
    }
    return results
  },

  // F9: merge the identity chain and read state per (type, key); pin keys; well-formedness.
  'meta-log-vector.json': ({ cases }) => {
    const identity_state = (address, entries) => {
      const oplog = create_oplog({ chain: chain_for(address, 'identity') })
      for (const { signed } of entries) {
        const { rejected } = merge_entries({ oplog, blocks: [hash_signed_entry(signed).bytes] })
        if (rejected.length > 0) throw new Error(`merge rejected ${rejected[0].hash}: ${rejected[0].error.message}`)
      }
      const retired = new Set([...identity_library_state(oplog).libraries]
        .filter(([, { retired: is_retired }]) => is_retired)
        .map(([library_address]) => identity_record_key({ type: 'library', address: library_address })))
      return (type, key) => {
        if (type === 'library' && retired.has(key)) return 'retired'
        return oplog.current.get(`${type}:${key}`)?.operation.op ?? 'none'
      }
    }
    return cases.map(({ name, inputs, expected }) => {
      if (inputs.entries !== undefined) {
        return {
          name, expected, actual: attempt(() => {
            const after_all = identity_state(inputs.library, inputs.entries)
            const retiring = inputs.entries.findLastIndex(({ signed }) => signed.payload.op === 'DEL' && signed.payload.value.type === 'library')
            const before = identity_state(inputs.library, inputs.entries.slice(0, retiring))
            return {
              current_state: expected.current_state.map(({ type, key }) => ({ type, key, state: after_all(type, key) })),
              state_before_second_library_retired: expected.state_before_second_library_retired.map(({ type, key }) => ({ type, key, state: before(type, key) }))
            }
          })
        }
      }
      if (inputs.cid !== undefined) {
        return {
          name, expected, actual: attempt(() => {
            const cid = canonical_cid(inputs.cid)
            return { canonical_cid: cid, pin_key: identity_record_key({ type: 'pin', cid }) }
          })
        }
      }
      return { name, expected, actual: { well_formed: !throws(() => validate_operation({ payload: inputs.payload, library_type: 'identity', write_list_signer: true })) } }
    })
  },

  // F6: announcement and heads encoding, the heads split, announced-entry trust checks.
  'network-message-vector.json': async ({ cases }) => {
    const text = (bytes) => Buffer.from(bytes).toString('utf8')
    const results = []
    for (const { name, inputs, expected } of cases) {
      let actual
      if (inputs.message?.libraries) {
        const { libraries, profiles } = inputs.message
        const bytes = encode_announcement({
          libraries: libraries.map(({ address, about }) => ({ address, about: about && announced_entry(about) })),
          profiles: profiles.map(announced_entry)
        })
        actual = {
          json: text(bytes), byte_length: bytes.length,
          about_entry_hash: hash_signed_entry(libraries[0].about).hash,
          profile_entry_hash: hash_signed_entry(profiles[0]).hash
        }
      } else if (inputs.message?.type === 'heads') {
        const batches = encode_heads_batches({ heads: inputs.message.heads })
        actual = batches.length === 1 ? { json: text(batches[0]), byte_length: batches[0].length } : { message_count: batches.length }
      } else if ('head_count' in inputs) {
        const heads = Array.from({ length: inputs.head_count }, (_, head) => compute_cid_string(encode_canonical({ head })))
        if (heads[0] !== inputs.first_head || heads.at(-1) !== inputs.last_head) throw new Error('heads-split-6000: head rule gives other first or last head')
        const batches = encode_heads_batches({ heads }).map((bytes) => ({ bytes, message: JSON.parse(text(bytes)) }))
        const one_message_byte_length = Buffer.byteLength(JSON.stringify({ type: 'heads', heads }))
        const minimum_message_count = Math.ceil(one_message_byte_length / NETWORK_MESSAGE_MAX_BYTES)
        actual = {
          one_message_byte_length,
          max_message_byte_length: NETWORK_MESSAGE_MAX_BYTES,
          minimum_message_count,
          incomplete_on_all_but_last: batches.slice(0, -1).every(({ message }) => message.incomplete === true) && !('incomplete' in batches.at(-1).message),
          concatenated_heads_equal_input: JSON.stringify(batches.flatMap(({ message }) => message.heads)) === JSON.stringify(heads)
        }
        results.push({
          name: `${name} split fits`,
          expected: { every_message_within_bound: true, message_count_at_least_minimum: true },
          actual: {
            every_message_within_bound: batches.every(({ bytes }) => bytes.length <= NETWORK_MESSAGE_MAX_BYTES),
            message_count_at_least_minimum: batches.length >= Math.max(2, minimum_message_count)
          }
        })
      } else if (inputs.kind === 'about') {
        const { name: discriminator } = parse_library_address(inputs.address)
        const chain = build_ac_chain({ name: discriminator, type: library_type_of(inputs.address), write_keys: inputs.write_list })
        if (chain.address !== inputs.address) throw new Error(`${name}: write list does not derive the announced address`)
        const verified = await verify_announced_library({
          announced: { address: inputs.address, about: inputs.entry },
          get_block: block_store_of([chain.write_list, chain.wrapper, chain.manifest]).get
        })
        actual = { accepted: verified?.about !== undefined }
      } else {
        actual = { accepted: verify_announced_profile(inputs.entry) !== undefined }
      }
      results.push({ name, expected, actual })
    }
    return results
  },

  // F0, F4: key derivation, signing input and digest, deterministic DER signature, entry hashes, verification.
  'signing-vector.json': ({ cases }) => cases.map(({ name, inputs, expected }) => {
    if ('signed_entry' in inputs) return { name, expected, actual: { valid: verify_entry_signature({ entry: inputs.signed_entry }) } }
    const actual = {
      unsigned_cbor_hex: hex(encode_canonical(unsigned_fields(inputs.unsigned_entry))),
      sha256_hex: hex(signing_digest(inputs.unsigned_entry))
    }
    if ('private_key_hex' in inputs) {
      const private_key = bytes_of(inputs.private_key_hex)
      const signed = sign_entry({ unsigned_entry: inputs.unsigned_entry, private_key })
      const hashed = hash_signed_entry(signed)
      Object.assign(actual, {
        public_key_hex: compressed_pubkey_from_private(private_key),
        signature_der_hex: signed.sig,
        signed_cbor_hex: hex(hashed.bytes),
        entry_hash: hashed.hash
      })
    }
    // A case expects a subset of these; the rest are not part of it.
    return { name, expected, actual: Object.fromEntries(Object.keys(expected).map((field) => [field, actual[field]])) }
  }),

  // F7 multi-block: import the rule-generated input with the unixfs-v1-2025 profile.
  'unixfs-vector.json': async ({ cases }) => {
    const results = []
    for (const { name, inputs, expected } of cases) {
      const source = Uint8Array.from({ length: inputs.byte_length }, (_, index) => index % inputs.byte_modulus)
      const blocks = new Map()
      const root_cid = await import_unixfs_file({ source, put: async (cid, bytes) => { blocks.set(format_cid(cid), { cid, bytes }) } })
      results.push({
        name, expected, actual: {
          root_cid,
          leaf_cids: [...blocks].filter(([, { cid }]) => cid.code === 0x55).map(([cid]) => cid),
          root_block_hex: hex(blocks.get(root_cid)?.bytes ?? [])
        }
      })
    }
    return results
  }
}

// Deep equality with object keys in any order.
const canonical = (value) => JSON.stringify(value, (_, inner) =>
  inner && typeof inner === 'object' && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner)
const short = (value) => {
  const json = JSON.stringify(value) ?? 'undefined'
  return json.length > 200 ? `${json.slice(0, 200)}...` : json
}

let failed = false
const files = readdirSync(vectors_dir).filter((file) => file.endsWith('.json')).sort()
for (const file of files.filter((file) => !(file in checkers))) {
  console.log(`${file} has no checker`)
  failed = true
}
for (const file of Object.keys(checkers).filter((file) => !files.includes(file))) {
  console.log(`${file} missing from ${vectors_dir}`)
  failed = true
}
for (const file of files.filter((file) => file in checkers)) {
  let results
  try {
    results = await checkers[file](JSON.parse(readFileSync(join(vectors_dir, file), 'utf8')))
  } catch (error) {
    console.log(`${file} checker failed: ${error.message}`)
    failed = true
    continue
  }
  const disagreeing = results.filter(({ expected, actual }) => canonical(expected) !== canonical(actual))
  const mode = checkers[file].mode ? ` (${checkers[file].mode})` : ''
  console.log(`${file} agree ${results.length - disagreeing.length}/${results.length}${mode}`)
  for (const { name, expected, actual } of disagreeing) {
    console.log(`  DISAGREE ${name}\n    expected ${short(expected)}\n    actual   ${short(actual)}`)
  }
  if (disagreeing.length > 0 || results.length === 0) failed = true
}
process.exit(failed ? 1 : 0)
