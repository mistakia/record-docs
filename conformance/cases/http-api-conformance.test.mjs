// Chapter 7 HTTP API (spec/7-http-api.yaml) without ingest: every path and
// method a node answers with no audio imported. Labels name any 64-hex track
// id (F12), so label writes need no track; `/tracks` is exercised for its
// paging, search and validation over an empty index. One node, with the
// network off, serves the whole file except the pause case, which needs a
// replicator and so a loopback node; cases that change shared state (a
// second own library, a profile, a pin) restore it or run where a later case
// cannot see it.

import assert from 'node:assert/strict'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { after, before, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { create_api_client } from '../harness/conformance-api-client.mjs'
import { start_loopback_node } from '../harness/conformance-loopback-network.mjs'
import { create_temporary_directory, start_node, stop_every_node } from '../harness/conformance-node-process.mjs'

after(stop_every_node)

let api
let identity
let own_libraries

before(async () => {
  const node = await start_node({ config: { network: false } })
  api = create_api_client({ base_url: node.base_url })
  identity = (await api.request('GET', '/identity')).body
  own_libraries = (await api.request('GET', '/identity/libraries')).body
})

// A track id no library holds: label writes may name any id (spec §2.5).
const track_id_of = (seed) => seed.repeat(64).slice(0, 64)
const UNHELD_TRACK_ID = track_id_of('a1')
// A syntactically valid library address no node holds.
const UNUSED_LIBRARY_ADDRESS = '/record/zBwWX6eaeb5ZhToR5AL62215fMiLTZYAtYpnDcBCebF4PJiLWK2n8MnGCArMMZc3nbLvaCGsg51etXpMrdVH5rgd9DUf8/library'
// The libp2p marshaled form (KeyType Secp256k1 = 2, 32 data bytes) of the
// test-only private key k = 1 (spec §3.4.5).
const TEST_ONLY_PRIVATE_KEY_HEX = `08021220${'00'.repeat(31)}01`
const DISCRIMINATOR_PATTERN = /^[0-9a-zA-Z-]*$/
const PUBLIC_KEY_PATTERN = /^0[23][0-9a-f]{64}$/
const ERROR_CODES = new Set(['VALIDATION_ERROR', 'NOT_FOUND', 'CONFLICT', 'UNAUTHORIZED', 'FORBIDDEN', 'CAPABILITY_EXPIRED', 'CAPABILITY_REVOKED', 'TRACK_ID_COLLISION', 'DEGENERATE_FINGERPRINT', 'RESOLVER_FAILED', 'INTERNAL_ERROR'])

const library_of_type = (type) => {
  const library = own_libraries.find((candidate) => candidate.library_type === type && !candidate.is_retired)
  assert.ok(library !== undefined, `the identity has no active ${type} library: ${JSON.stringify(own_libraries)}`)
  return library
}

// The Error envelope every non-2xx response uses.
const assert_error = (response, status, code) => {
  assert.equal(response.status, status, `expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`)
  assert.equal(typeof response.body?.error?.message, 'string', `no error envelope: ${JSON.stringify(response.body)}`)
  assert.ok(ERROR_CODES.has(response.body.error.code), `unknown error code ${response.body.error.code}`)
  if (code !== undefined) assert.equal(response.body.error.code, code)
}

const assert_ok = (response, status = 200) => {
  assert.equal(response.status, status, `expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`)
  return response.body
}

const LIBRARY_FIELDS = ['id', 'address', 'library_type', 'track_count', 'audio_size_bytes', 'length', 'heads', 'replication_status', 'is_replicating', 'connected', 'is_loading_index', 'is_processing_index', 'is_linked', 'is_own', 'is_retired', 'held_capability_ids', 'peer_ids']
const assert_library = (library) => {
  for (const field of LIBRARY_FIELDS) assert.ok(field in library, `Library lacks ${field}: ${JSON.stringify(library)}`)
  assert.ok(['recordstore', 'listens', 'labels'].includes(library.library_type))
  assert.ok(Array.isArray(library.heads) && Array.isArray(library.held_capability_ids) && Array.isArray(library.peer_ids))
  assert.equal(typeof library.replication_status.progress, 'number')
  assert.equal(typeof library.replication_status.total, 'number')
  for (const field of ['is_replicating', 'connected', 'is_loading_index', 'is_processing_index', 'is_linked', 'is_own', 'is_retired']) {
    assert.equal(typeof library[field], 'boolean', `Library.${field}`)
  }
}

const assert_track_list = (body) => {
  assert.ok(Array.isArray(body.items), JSON.stringify(body))
  assert.equal(typeof body.total, 'number')
}

const assert_profile = (profile) => {
  for (const field of ['public_key', 'name', 'bio', 'avatar']) assert.ok(field in profile, `Profile lacks ${field}`)
  assert.match(profile.public_key, PUBLIC_KEY_PATTERN)
}

const assert_capability = (capability) => {
  for (const field of ['capability_id', 'library_address', 'issuer', 'grantee', 'actions', 'filter', 'conditions', 'issued_at_ms', 'status']) {
    assert.ok(field in capability, `Capability lacks ${field}: ${JSON.stringify(capability)}`)
  }
  assert.ok(['active', 'expired', 'revoked', 'inert'].includes(capability.status))
}

// The labels the identity's labels library applies to a track, read from
// GET /libraries/{address}/labels (ordered by track id, spec chapter 7).
const labels_on = async (track_id, address = library_of_type('labels').address) => {
  const page = assert_ok(await api.request('GET', '/libraries/{address}/labels', { address }, { query: { limit: 500 } }))
  return page.items.find((item) => item.track_id === track_id)?.tags ?? []
}

// A minimal 1x1 PNG, built so no binary fixture is committed.
const crc32 = (bytes) => {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}
const png_chunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
const one_pixel_png = (red) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(1, 0)
  header.writeUInt32BE(1, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    png_chunk('IHDR', header),
    png_chunk('IDAT', deflateSync(Buffer.from([0, red, 0, 0]))),
    png_chunk('IEND', Buffer.alloc(0))
  ])
}
const image_form = (bytes, type = 'image/png', name = 'image.png') => {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  return form
}

describe('§7 node and identity reads', () => {
  test('§7 GET /settings answers a Settings object carrying peer_id', async () => {
    const settings = assert_ok(await api.request('GET', '/settings'))
    assert.equal(typeof settings.peer_id, 'string')
    assert.ok(settings.peer_id.length > 0)
  })

  test('§7 GET /peers answers an array of Peer, empty with the network off', async () => {
    const peers = assert_ok(await api.request('GET', '/peers'))
    assert.ok(Array.isArray(peers))
    assert.deepEqual(peers, [])
  })

  test('§7 GET /identity answers a compressed public key and the identity and own library addresses', async () => {
    assert.match(identity.public_key, PUBLIC_KEY_PATTERN)
    assert.match(identity.meta_log_address, /^\/record\/[^/]+\/identity$/)
    assert.equal(library_of_type('recordstore').address, identity.own_library_address)
  })

  test('§7 GET /identity/export answers the hex marshaled keypair', async () => {
    const exported = assert_ok(await api.request('GET', '/identity/export'))
    assert.match(exported.public_key, /^[0-9a-f]+$/)
    assert.match(exported.private_key, /^[0-9a-f]+$/)
    // The marshaled public key carries the identity's compressed key.
    assert.ok(exported.public_key.endsWith(identity.public_key), `${exported.public_key} does not carry ${identity.public_key}`)
  })

  test('§3.4.5 [MUST NOT] the test-only private key k=1 must not be used: POST /identity/import refuses it', async () => {
    assert_error(await api.request('POST', '/identity/import', {}, { json: { private_key: TEST_ONLY_PRIVATE_KEY_HEX } }), 400, 'VALIDATION_ERROR')
    assert.equal((await api.request('GET', '/identity')).body.public_key, identity.public_key)
  })

  test('§7 POST /identity/import refuses a private key that is not hex marshaled with 400', async () => {
    assert_error(await api.request('POST', '/identity/import', {}, { json: { private_key: 'not-a-key' } }), 400, 'VALIDATION_ERROR')
    assert.equal((await api.request('GET', '/identity')).body.public_key, identity.public_key)
  })

  test('§7 GET /identity/libraries lists the own recordstore, listens and labels libraries', async () => {
    for (const library of own_libraries) {
      assert_library(library)
      assert.equal(library.is_own, true)
    }
    for (const type of ['recordstore', 'listens', 'labels']) library_of_type(type)
  })

  test('§7 GET /identity/capabilities answers an array of Capability, empty for a new identity', async () => {
    const capabilities = assert_ok(await api.request('GET', '/identity/capabilities'))
    assert.ok(Array.isArray(capabilities))
    for (const capability of capabilities) assert_capability(capability)
  })

  test('§7 GET /identity/meta-log answers a MetaLogPage, filtered by type and paged by limit', async () => {
    const page = assert_ok(await api.request('GET', '/identity/meta-log'))
    assert.equal(page.address, identity.meta_log_address)
    assert.ok(Array.isArray(page.heads) && Array.isArray(page.items))
    assert.equal(typeof page.total, 'number')
    assert.ok(page.total >= own_libraries.length, 'every own library has a library record')
    for (const record of page.items) {
      for (const field of ['entry_hash', 'op', 'type', 'key', 'record', 'clock_time', 'timestamp_ms', 'is_current']) {
        assert.ok(field in record, `MetaLogRecord lacks ${field}: ${JSON.stringify(record)}`)
      }
      assert.ok(['PUT', 'DEL'].includes(record.op))
    }
    for (let index = 1; index < page.items.length; index += 1) {
      assert.ok(page.items[index - 1].clock_time >= page.items[index].clock_time, 'newest first by clock_time')
    }

    const libraries = assert_ok(await api.request('GET', '/identity/meta-log', {}, { query: { type: 'library', current_only: true } }))
    assert.ok(libraries.items.length >= 3)
    assert.ok(libraries.items.every((record) => record.type === 'library' && record.is_current))

    const first = assert_ok(await api.request('GET', '/identity/meta-log', {}, { query: { limit: 1 } }))
    assert.equal(first.items.length, 1)
    assert.equal(first.total, page.total)
    const second = assert_ok(await api.request('GET', '/identity/meta-log', {}, { query: { limit: 1, offset: 1 } }))
    assert.equal(second.items[0].entry_hash, page.items[1].entry_hash)
  })

  test('§7 GET /identity/meta-log refuses an unknown type and an out-of-range limit with 400', async () => {
    assert_error(await api.request('GET', '/identity/meta-log', {}, { query: { type: 'mixtape' } }), 400, 'VALIDATION_ERROR')
    assert_error(await api.request('GET', '/identity/meta-log', {}, { query: { limit: 501 } }), 400, 'VALIDATION_ERROR')
  })
})

describe('§7 libraries', () => {
  test('§3.6 [MUST] a library address from GET /libraries round-trips unchanged through GET /libraries/{address}', async () => {
    const libraries = assert_ok(await api.request('GET', '/libraries'))
    assert.ok(Array.isArray(libraries))
    assert.ok(libraries.length > 0, 'the own libraries are locally known')
    assert.ok(libraries.every((library) => library.address !== identity.meta_log_address), 'identity libraries are not listed')
    for (const listed of libraries) {
      assert_library(listed)
      const fetched = assert_ok(await api.request('GET', '/libraries/{address}', { address: listed.address }))
      assert.equal(fetched.address, listed.address)
      assert.equal(fetched.id, listed.id)
    }
  })

  test('§7 POST /libraries refuses a request without library_address with 400', async () => {
    assert_error(await api.request('POST', '/libraries', {}, { json: { alias: 'nothing' } }), 400, 'VALIDATION_ERROR')
  })

  test('§7 DELETE /libraries/{address} refuses to unlink an own library with 409', async () => {
    const address = library_of_type('recordstore').address
    assert_error(await api.request('DELETE', '/libraries/{address}', { address }), 409, 'CONFLICT')
    assert.equal(assert_ok(await api.request('GET', '/libraries/{address}', { address })).is_own, true)
  })

  test('§7 GET /libraries/{address}/replication-policy is full for an own library, and PUT on it fails with 409', async () => {
    const address = library_of_type('recordstore').address
    const policy = assert_ok(await api.request('GET', '/libraries/{address}/replication-policy', { address }))
    assert.equal(policy.mode, 'full')
    assert.equal(policy.filter, null)
    assert.equal(typeof policy.connected, 'boolean')
    assert_error(await api.request('PUT', '/libraries/{address}/replication-policy', { address }, { json: { mode: 'index_only' } }), 409, 'CONFLICT')
    assert.equal(assert_ok(await api.request('GET', '/libraries/{address}/replication-policy', { address })).mode, 'full')
  })

  // With the network off a node replicates nothing, so pausing is observable
  // only on a node with the network on: a loopback node with no peers.
  test('§7 POST /libraries/{address}/disconnect and /connect answer 202 and toggle Library.connected', async () => {
    const node = await start_loopback_node()
    try {
      const client = create_api_client({ base_url: node.base_url })
      const { own_library_address: address } = assert_ok(await client.request('GET', '/identity'))
      const connected_within = async (expected) => {
        const started = performance.now()
        while (performance.now() - started < 10_000) {
          if (assert_ok(await client.request('GET', '/libraries/{address}', { address })).connected === expected) return
          await delay(100)
        }
        assert.fail(`Library.connected did not become ${expected} within 10 s`)
      }
      assert.equal((await client.request('POST', '/libraries/{address}/disconnect', { address })).status, 202)
      await connected_within(false)
      assert.equal(assert_ok(await client.request('GET', '/libraries/{address}/replication-policy', { address })).connected, false)
      assert.equal((await client.request('POST', '/libraries/{address}/connect', { address })).status, 202)
      await connected_within(true)
      assert.equal(assert_ok(await client.request('GET', '/libraries/{address}/replication-policy', { address })).connected, true)
    } finally {
      await node.stop()
    }
  })

  test('§7 GET /libraries/{address}/profile answers the identity profile for an own library', async () => {
    const address = library_of_type('recordstore').address
    const profile = assert_ok(await api.request('GET', '/libraries/{address}/profile', { address }))
    assert_profile(profile)
    assert.equal(profile.public_key, identity.public_key)
    assert.deepEqual(profile, assert_ok(await api.request('GET', '/identity/profile')))
  })
})

describe('§2.6 About', () => {
  test('§7 POST /libraries/{address}/about [MUST] takes a name only (§2.6)', async () => {
    const address = library_of_type('recordstore').address
    const written = assert_ok(await api.request('POST', '/libraries/{address}/about', { address }, { json: { name: 'Mine' } }))
    assert.deepEqual(written, { library_address: address, name: 'Mine' })
    assert.deepEqual(assert_ok(await api.request('GET', '/libraries/{address}/about', { address })), { library_address: address, name: 'Mine' })
    assert.equal(assert_ok(await api.request('GET', '/libraries/{address}', { address })).name, 'Mine')
  })

  test('§2.6 [MUST] POST /libraries/{address}/about refuses an empty or over-128-byte name with 400', async () => {
    const address = library_of_type('recordstore').address
    for (const name of ['', 'n'.repeat(129), 'é'.repeat(65)]) {
      assert_error(await api.request('POST', '/libraries/{address}/about', { address }, { json: { name } }), 400, 'VALIDATION_ERROR')
    }
    const at_bound = 'é'.repeat(64)
    assert.equal(assert_ok(await api.request('POST', '/libraries/{address}/about', { address }, { json: { name: at_bound } })).name, at_bound)
    assert.equal(assert_ok(await api.request('GET', '/libraries/{address}/about', { address })).name, at_bound)
  })
})

describe('§2.5 labels', () => {
  test('§7 PATCH /tracks/{id}/tags writes labels on a track id no library holds and answers TrackLabels', async () => {
    const track_id = track_id_of('b2')
    const added = assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { add: ['house', 'deep'] } }))
    assert.equal(added.track_id, track_id)
    assert.deepEqual([...added.tags].sort(), ['deep', 'house'])
    const removed = assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { remove: ['deep'] } }))
    assert.deepEqual(removed.tags, ['house'])
    const set = assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { set: ['techno'] } }))
    assert.deepEqual(set.tags, ['techno'])
    assert.deepEqual(await labels_on(track_id), ['techno'])
    // Repeating a write that changes nothing is safe.
    assert.deepEqual(assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { add: ['techno'] } })).tags, ['techno'])
  })

  test('§7 PATCH /tracks/{id}/tags normalises a label to NFC', async () => {
    const track_id = track_id_of('b3')
    const written = assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { add: ['cafe\u0301'] } }))
    assert.deepEqual(written.tags, ['café'])
  })

  test('§2.5 [MUST] PATCH /tracks/{id}/tags refuses an empty, over-128-byte or control-character label and a malformed track id with 400', async () => {
    const track_id = track_id_of('c4')
    for (const label of ['', 'x'.repeat(129), 'tab\there', 'null\u0000byte', 'bell\u0007']) {
      assert_error(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { add: [label] } }), 400, 'VALIDATION_ERROR')
    }
    for (const malformed_id of ['abc', track_id_of('C4'), `${track_id}0`, 'g'.repeat(64)]) {
      assert_error(await api.request('PATCH', '/tracks/{id}/tags', { id: malformed_id }, { json: { add: ['fine'] } }), 400, 'VALIDATION_ERROR')
    }
    assert.deepEqual(await labels_on(track_id), [])
  })

  test('§2.5 [MUST] PATCH /tracks/{id}/tags with no change, or a label both added and removed, fails with 400', async () => {
    const track_id = track_id_of('d5')
    for (const json of [{}, { add: ['both'], remove: ['both'] }, { set: ['one'], add: ['two'] }]) {
      assert_error(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json }), 400, 'VALIDATION_ERROR')
    }
    assert.deepEqual(await labels_on(track_id), [])
  })

  test('§2.8.3 [MUST] a 130-byte label (65 é) fails with 400 and a 128-byte label is written', async () => {
    const track_id = track_id_of('e6')
    assert_error(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { add: ['é'.repeat(65)] } }), 400, 'VALIDATION_ERROR')
    assert.deepEqual(await labels_on(track_id), [])
    const at_bound = 'é'.repeat(64)
    assert.deepEqual(assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id }, { json: { add: [at_bound] } })).tags, [at_bound])
    assert.deepEqual(await labels_on(track_id), [at_bound])
  })

  test('§7 POST /tags sets and DELETE /tags unsets one label on any track id', async () => {
    const track_id = track_id_of('f7')
    const set = assert_ok(await api.request('POST', '/tags', {}, { json: { track_id, tag: 'ambient' } }))
    assert.deepEqual(set, { track_id, tags: ['ambient'] })
    const unset = assert_ok(await api.request('DELETE', '/tags', {}, { query: { track_id, tag: 'ambient' } }))
    assert.deepEqual(unset, { track_id, tags: [] })
    assert.deepEqual(await labels_on(track_id), [])
    assert_error(await api.request('POST', '/tags', {}, { json: { track_id: 'short', tag: 'ambient' } }), 400, 'VALIDATION_ERROR')
    assert_error(await api.request('DELETE', '/tags', {}, { query: { track_id } }), 400, 'VALIDATION_ERROR')
  })

  test('§7 POST /tags/batch applies items in order and answers one LabelBatchResult per item', async () => {
    const first = track_id_of('0a')
    const second = track_id_of('0b')
    const batch = assert_ok(await api.request('POST', '/tags/batch', {}, { json: { items: [{ track_id: first, add: ['x', 'y'] }, { track_id: second, set: ['z'] }, { track_id: first, remove: ['y'] }] } }))
    assert.deepEqual(batch.results.map(({ track_id, status }) => [track_id, status]), [[first, 'updated'], [second, 'updated'], [first, 'updated']])
    assert.deepEqual(batch.results[2].tags, ['x'])
    assert.deepEqual(await labels_on(first), ['x'])
    assert.deepEqual(await labels_on(second), ['z'])
    const repeated = assert_ok(await api.request('POST', '/tags/batch', {}, { json: { items: [{ track_id: first, add: ['x'] }] } }))
    assert.deepEqual(repeated.results.map(({ status }) => status), ['unchanged'])
  })

  test('§7 POST /tags/batch fails as a whole with 400 when one item breaks the label rules, and applies nothing', async () => {
    const first = track_id_of('0c')
    const second = track_id_of('0d')
    const invalid = { items: [{ track_id: first, add: ['fine'] }, { track_id: second, add: ['é'.repeat(65)] }] }
    assert_error(await api.request('POST', '/tags/batch', {}, { json: invalid }), 400, 'VALIDATION_ERROR')
    assert_error(await api.request('POST', '/tags/batch', {}, { json: { items: [] } }), 400, 'VALIDATION_ERROR')
    const too_many = Array.from({ length: 201 }, () => ({ track_id: first, add: ['fine'] }))
    assert_error(await api.request('POST', '/tags/batch', {}, { json: { items: too_many } }), 400, 'VALIDATION_ERROR')
    assert.deepEqual(await labels_on(first), [])
    assert.deepEqual(await labels_on(second), [])
  })

  test('§7 GET /libraries/{address}/labels answers a LabelStatePage ordered by track_id and paged', async () => {
    const address = library_of_type('labels').address
    for (const seed of ['3c', '1c', '2c']) {
      assert_ok(await api.request('PATCH', '/tracks/{id}/tags', { id: track_id_of(seed) }, { json: { add: ['ordered'] } }))
    }
    const page = assert_ok(await api.request('GET', '/libraries/{address}/labels', { address }))
    assert.equal(page.library_address, address)
    assert.equal(page.total, page.items.length)
    const ids = page.items.map(({ track_id }) => track_id)
    assert.deepEqual(ids, [...ids].sort())
    assert.ok(page.items.every((item) => /^[a-f0-9]{64}$/.test(item.track_id) && item.tags.length >= 1))
    const second = assert_ok(await api.request('GET', '/libraries/{address}/labels', { address }, { query: { offset: 1, limit: 1 } }))
    assert.deepEqual(second.items, [page.items[1]])
    assert.equal(second.total, page.total)
  })

  test('§7 GET /tags answers TagCount items, counting only live tracks in scope', async () => {
    assert_ok(await api.request('POST', '/tags', {}, { json: { track_id: UNHELD_TRACK_ID, tag: 'view/unheld' } }))
    const counts = assert_ok(await api.request('GET', '/tags'))
    assert.ok(Array.isArray(counts))
    for (const count of counts) {
      assert.equal(typeof count.tag, 'string')
      assert.equal(typeof count.count, 'number')
      assert.equal(typeof count.managed, 'boolean')
    }
    // No library holds the labelled track, so no label counts a live track.
    assert.ok(counts.every((count) => count.count === 0 || count.tag !== 'view/unheld'))
    const prefixed = assert_ok(await api.request('GET', '/tags', {}, { query: { prefix: 'view/' } }))
    assert.ok(prefixed.every((count) => count.tag.startsWith('view/')))
  })
})

describe('§7 tracks without ingest', () => {
  test('§7 GET /tracks answers a TrackList and honours offset, limit, query and sort', async () => {
    const all = assert_ok(await api.request('GET', '/tracks'))
    assert_track_list(all)
    assert.equal(all.items.length, all.total)
    const paged = assert_ok(await api.request('GET', '/tracks', {}, { query: { offset: 0, limit: 1 } }))
    assert_track_list(paged)
    assert.ok(paged.items.length <= 1)
    assert.equal(paged.total, all.total)
    const beyond = assert_ok(await api.request('GET', '/tracks', {}, { query: { offset: all.total + 10, limit: 5 } }))
    assert.deepEqual(beyond.items, [])
    const searched = assert_ok(await api.request('GET', '/tracks', {}, { query: { query: 'no such title anywhere', sort: 'title', order: 'asc' } }))
    assert.deepEqual(searched, { items: [], total: 0 })
    const labelled = assert_ok(await api.request('GET', '/tracks', {}, { query: { tags: ['techno'] } }))
    assert.deepEqual(labelled.items, [], 'a label on a track no library holds makes no track')
  })

  test('§7 GET /tracks refuses an out-of-range limit or offset and an unlisted sort with 400', async () => {
    for (const query of [{ limit: 0 }, { limit: 501 }, { offset: -1 }, { sort: 'id; DROP TABLE tracks' }, { order: 'sideways' }]) {
      assert_error(await api.request('GET', '/tracks', {}, { query }), 400, 'VALIDATION_ERROR')
    }
  })

  test('§7 POST /tracks refuses a request without content_cid with 400', async () => {
    assert_error(await api.request('POST', '/tracks', {}, { json: { tags: ['x'] } }), 400, 'VALIDATION_ERROR')
  })

  test('§7 PATCH /tracks/{id} answers 404 for a track no library holds and 400 for an empty tags object', async () => {
    assert_error(await api.request('PATCH', '/tracks/{id}', { id: UNHELD_TRACK_ID }, { json: { tags: { title: 'Nothing' } } }), 404, 'NOT_FOUND')
    assert_error(await api.request('PATCH', '/tracks/{id}', { id: UNHELD_TRACK_ID }, { json: { tags: {} } }), 400, 'VALIDATION_ERROR')
  })

  test('§7 POST /tracks/{id}/rederive answers 404 for a track no library holds and 400 for a malformed id', async () => {
    assert_error(await api.request('POST', '/tracks/{id}/rederive', { id: UNHELD_TRACK_ID }), 404, 'NOT_FOUND')
    assert_error(await api.request('POST', '/tracks/{id}/rederive', { id: 'not-a-track-id' }), 400, 'VALIDATION_ERROR')
  })

  test('§7 DELETE /tracks/{id} answers 404 for a track the own library does not hold', async () => {
    assert_error(await api.request('DELETE', '/tracks/{id}', { id: UNHELD_TRACK_ID }), 404, 'NOT_FOUND')
  })
})

describe('§2.7 listens', () => {
  const listens_address = () => library_of_type('listens').address
  const post_listen = async (json) => await api.request('POST', '/listens', {}, { json })

  const assert_listen_without_track_id_fails = async () => {
    const library_address = identity.own_library_address
    assert_error(await post_listen({ library_address }), 400, 'VALIDATION_ERROR')
    assert_error(await post_listen({ track_id: '', library_address }), 400, 'VALIDATION_ERROR')
  }

  // A listen with a client_listen_id, then a DEL of it aimed at the listens
  // library: the DEL fails, and re-posting the same client_listen_id still
  // counts the one listen.
  const assert_listen_survives_delete = async (seed) => {
    const track_id = track_id_of(seed)
    const listen = { track_id, library_address: identity.own_library_address, listened_at_ms: Date.now(), client_listen_id: `listen-${seed}` }
    assert.equal(assert_ok(await post_listen(listen)).count, 1)
    const refused = await api.request('DELETE', '/tracks/{id}', { id: track_id }, { query: { library_address: listens_address() } })
    assert.ok(refused.status >= 400 && refused.status < 500, `DELETE on the listens library answered ${refused.status}`)
    assert_error(refused, refused.status)
    assert.equal(assert_ok(await post_listen(listen)).count, 1)
  }

  test('§2.7 §6.5 [MUST] POST /listens without track_id fails with 400', assert_listen_without_track_id_fails)

  test('§2.7 §2.8.2 §6.5 [MUST] DELETE /tracks/{id} targeting the listens library fails and the listen stays', async () => { await assert_listen_survives_delete('61') })

  test('§2.7 a listen posted with a client_listen_id is listed with it', async () => {
    const track_id = track_id_of('71')
    const library_address = identity.own_library_address
    const listened_at_ms = Date.now() - 1000
    const first = assert_ok(await post_listen({ track_id, library_address, listened_at_ms, client_listen_id: '0b9d6c1e-4f8a-4c5e-9a57-3e2f1d0c8b7a' }))
    assert.equal(first.track_id, track_id)
    assert.equal(first.count, 1)
    // The node holds the listen under its client_listen_id: a retry appends nothing.
    assert.equal(assert_ok(await post_listen({ track_id, library_address, listened_at_ms, client_listen_id: '0b9d6c1e-4f8a-4c5e-9a57-3e2f1d0c8b7a' })).count, 1)
    for (const [index, client_listen_id] of ['k', 'k'.repeat(128), 'A.b_c:d-9'].entries()) {
      assert.equal(assert_ok(await post_listen({ track_id, library_address, listened_at_ms, client_listen_id })).count, index + 2)
    }
    assert.equal(assert_ok(await post_listen({ track_id, library_address, listened_at_ms, client_listen_id: 'k' })).count, 4)
  })

  test('§7 POST /listens refuses a client_listen_id without listened_at_ms or outside its pattern with 400', async () => {
    const track_id = track_id_of('72')
    const library_address = identity.own_library_address
    assert_error(await post_listen({ track_id, library_address, client_listen_id: 'no-time' }), 400, 'VALIDATION_ERROR')
    for (const client_listen_id of ['', 'k'.repeat(129), 'clé', 'with space']) {
      assert_error(await post_listen({ track_id, library_address, listened_at_ms: Date.now(), client_listen_id }), 400, 'VALIDATION_ERROR')
    }
  })

  test('§7 POST /listens refuses a listened_at_ms over 5 minutes ahead or over 90 days behind with 400', async () => {
    const track_id = track_id_of('73')
    const library_address = identity.own_library_address
    const minute = 60_000
    assert_error(await post_listen({ track_id, library_address, listened_at_ms: Date.now() + 10 * minute }), 400, 'VALIDATION_ERROR')
    assert_error(await post_listen({ track_id, library_address, listened_at_ms: Date.now() - 91 * 24 * 60 * minute }), 400, 'VALIDATION_ERROR')
    assert.equal(assert_ok(await post_listen({ track_id, library_address })).count, 1)
  })

  test('§7 GET /listens answers a TrackList and honours limit', async () => {
    const listens = assert_ok(await api.request('GET', '/listens'))
    assert_track_list(listens)
    const limited = assert_ok(await api.request('GET', '/listens', {}, { query: { limit: 1 } }))
    assert.ok(limited.items.length <= 1)
    assert.equal(limited.total, listens.total)
  })
})

describe('§7 images, profile and pins', () => {
  let image_cid

  test('§7 POST /images stores an image, answers its CID and sniffed MIME type, and GET and HEAD /images/{cid} serve it', async () => {
    const bytes = one_pixel_png(200)
    const stored = assert_ok(await api.request('POST', '/images', {}, { form: image_form(bytes) }), 201)
    assert.equal(typeof stored.cid, 'string')
    assert.equal(stored.mime, 'image/png')
    image_cid = stored.cid
    // Uploading bytes the node already holds returns the same CID.
    assert.equal(assert_ok(await api.request('POST', '/images', {}, { form: image_form(bytes) }), 201).cid, image_cid)
    const served = await api.request('GET', '/images/{cid}', { cid: image_cid }, { response_type: 'bytes' })
    assert.equal(served.status, 200)
    assert.equal(served.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(served.body), bytes)
    assert.equal((await api.request('HEAD', '/images/{cid}', { cid: image_cid })).status, 200)
  })

  test('§7 POST /images refuses bytes that do not sniff as an image with 400 and a file over 16 MiB with 413', async () => {
    assert_error(await api.request('POST', '/images', {}, { form: image_form(Buffer.from('plain text, not an image'), 'image/png') }), 400, 'VALIDATION_ERROR')
    const oversized = Buffer.concat([one_pixel_png(10), Buffer.alloc(16 * 1024 * 1024)])
    assert_error(await api.request('POST', '/images', {}, { form: image_form(oversized) }), 413, 'VALIDATION_ERROR')
  })

  test('§7 PUT /identity/profile [MUST] rejects an avatar that is not a CID (§4.8.2)', async () => {
    const before_profile = assert_ok(await api.request('GET', '/identity/profile'))
    for (const avatar of ['https://example.com/me.png', 'ipfs://not-a-cid', '']) {
      assert_error(await api.request('PUT', '/identity/profile', {}, { json: { avatar } }), 400, 'VALIDATION_ERROR')
    }
    assert.deepEqual(assert_ok(await api.request('GET', '/identity/profile')), before_profile)
    assert.ok(image_cid !== undefined, 'the POST /images case stores the avatar')
    const with_avatar = assert_ok(await api.request('PUT', '/identity/profile', {}, { json: { name: 'Ada', avatar: image_cid } }))
    assert_profile(with_avatar)
    // The node records the avatar in canonical form: CIDv1, base32.
    assert.match(with_avatar.avatar, /^b[a-z2-7]+$/)
    // The PUT replaces the whole profile: omitting the avatar clears it.
    const replaced = assert_ok(await api.request('PUT', '/identity/profile', {}, { json: { name: 'Ada' } }))
    assert.deepEqual(replaced, { public_key: identity.public_key, name: 'Ada', bio: null, avatar: null })
    assert.deepEqual(assert_ok(await api.request('GET', '/identity/profile')), replaced)
  })

  test('§7 PUT /identity/profile refuses an empty or over-128-byte name and an over-1024-byte bio with 400', async () => {
    for (const json of [{ name: '' }, { name: 'é'.repeat(65) }, { bio: 'b'.repeat(1025) }]) {
      assert_error(await api.request('PUT', '/identity/profile', {}, { json }), 400, 'VALIDATION_ERROR')
    }
  })

  test('§7 POST and DELETE /tracks/{cid}/pin write and remove a pin record in the identity library', async () => {
    assert.ok(image_cid !== undefined, 'the POST /images case stores the blob to pin')
    const pins = async () => assert_ok(await api.request('GET', '/identity/meta-log', {}, { query: { type: 'pin', current_only: true } })).items
    const before_pins = (await pins()).filter((record) => record.op === 'PUT').length
    assert.equal((await api.request('POST', '/tracks/{cid}/pin', { cid: image_cid })).status, 204)
    const pinned = (await pins()).filter((record) => record.op === 'PUT')
    assert.equal(pinned.length, before_pins + 1)
    // The pin record carries the canonical CID form (spec §4.8.2): CIDv1, base32.
    assert.ok(pinned.some((record) => /^b[a-z2-7]+$/.test(record.record.cid)), JSON.stringify(pinned))
    // Pinning a pinned blob is a no-op.
    const total_before = assert_ok(await api.request('GET', '/identity/meta-log')).total
    assert.equal((await api.request('POST', '/tracks/{cid}/pin', { cid: image_cid })).status, 204)
    assert.equal(assert_ok(await api.request('GET', '/identity/meta-log')).total, total_before)
    assert.equal((await api.request('DELETE', '/tracks/{cid}/pin', { cid: image_cid })).status, 204)
    assert.equal((await pins()).filter((record) => record.op === 'PUT').length, before_pins)
  })

  test('§7 POST /tracks/{cid}/pin refuses a string that is not a CID with 400', async () => {
    assert_error(await api.request('POST', '/tracks/{cid}/pin', { cid: 'not-a-cid' }), 400, 'VALIDATION_ERROR')
  })
})

describe('§7 capabilities', () => {
  const grantee_key = `02${'7a'.repeat(32)}`

  test('§7 POST /libraries/{address}/capabilities issues a capability that GET lists and DELETE revokes', async () => {
    const address = library_of_type('recordstore').address
    const issued = assert_ok(await api.request('POST', '/libraries/{address}/capabilities', { address }, { json: { grantee: { type: 'key', key: grantee_key }, actions: ['library.write_label'] } }), 201)
    assert_capability(issued)
    assert.equal(issued.library_address, address)
    assert.equal(issued.issuer, identity.public_key)
    assert.deepEqual(issued.actions, ['library.write_label'])
    assert.equal(issued.status, 'active')
    const listed = assert_ok(await api.request('GET', '/libraries/{address}/capabilities', { address }))
    assert.ok(listed.some((capability) => capability.capability_id === issued.capability_id))
    assert.equal((await api.request('DELETE', '/libraries/{address}/capabilities/{id}', { address, id: issued.capability_id })).status, 204)
    const revoked = assert_ok(await api.request('GET', '/libraries/{address}/capabilities', { address }))
      .find((capability) => capability.capability_id === issued.capability_id)
    assert.equal(revoked.status, 'revoked')
    assert.equal(typeof revoked.revoked_by, 'string')
    // The grantee is another key, so the identity holds none of these.
    const held = assert_ok(await api.request('GET', '/identity/capabilities'))
    assert.ok(held.every((capability) => capability.capability_id !== issued.capability_id))
  })

  test('§7 POST /libraries/{address}/capabilities refuses an action type the node does not recognise with 400', async () => {
    const address = library_of_type('recordstore').address
    const json = { grantee: { type: 'key', key: grantee_key }, actions: ['library.rewrite_history'] }
    assert_error(await api.request('POST', '/libraries/{address}/capabilities', { address }, { json }), 400, 'VALIDATION_ERROR')
  })
})

describe('§7 resolve and URL import', () => {
  test('§7 GET /resolve refuses a loopback URL with 400', async () => {
    for (const url of ['http://127.0.0.1/track', 'http://localhost:8080/track', 'http://[::1]/track']) {
      assert_error(await api.request('GET', '/resolve', {}, { query: { url } }), 400, 'VALIDATION_ERROR')
    }
  })

  test('§7 GET /resolve refuses a URL that is not http(s) or is missing with 400', async () => {
    assert_error(await api.request('GET', '/resolve', {}, { query: { url: 'ftp://example.com/track' } }), 400, 'VALIDATION_ERROR')
    assert_error(await api.request('GET', '/resolve'), 400, 'VALIDATION_ERROR')
  })

  test('§7 POST /import/url refuses a loopback URL with 400', async () => {
    assert_error(await api.request('POST', '/import/url', {}, { json: { url: 'http://127.0.0.1/track' } }), 400, 'VALIDATION_ERROR')
  })
})

// GET /resolve through a fake yt-dlp handed to the node as ytdlp_path. The
// fake answers three public IP-literal URLs from fixed records and logs the
// arguments of every call, so no network is reached. Two spellings name
// one source; the third record has no id.
describe('[node contract] GET /resolve through ytdlp_path', () => {
  const HOST = 'http://93.184.215.14'
  const WATCH_URL = `${HOST}/watch?v=conformance1`
  const SHORT_URL = `${HOST}/short/conformance1`
  const NO_ID_URL = `${HOST}/no-id`
  const STREAM_URL = `${HOST}/stream/conformance1.m4a`
  const record = (fields) => JSON.stringify({ extractor: 'conformance', url: STREAM_URL, http_headers: { 'User-Agent': 'conformance' }, fulltitle: 'Conformance Sweep', duration: 5, ...fields })
  let resolver
  let call_log

  before(async () => {
    const directory = await create_temporary_directory('fake-ytdlp')
    call_log = join(directory, 'calls.log')
    const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`
    const answer = (url, line) => `  ${quoted(url)}) printf '%s\\n' ${quoted(line)} ;;`
    const script = join(directory, 'yt-dlp')
    await writeFile(script, [
      '#!/bin/sh',
      `{ printf '%s\\n' "$@"; printf -- '--- end of call\\n'; } >> ${quoted(call_log)}`,
      'for url do :; done',
      'case "$url" in',
      answer(WATCH_URL, record({ id: 'conformance1', webpage_url: WATCH_URL })),
      answer(SHORT_URL, record({ id: 'conformance1', webpage_url: SHORT_URL, url: `${STREAM_URL}?spelling=short` })),
      answer(NO_ID_URL, record({ webpage_url: NO_ID_URL })),
      "  *) echo 'ERROR: Unsupported URL' >&2; exit 1 ;;",
      'esac',
      ''
    ].join('\n'))
    await chmod(script, 0o755)
    const node = await start_node({ config: { network: false, ytdlp_path: script } })
    resolver = create_api_client({ base_url: node.base_url })
  })

  const resolve = async (url) => await resolver.request('GET', '/resolve', {}, { query: { url }, response_type: 'text' })
  const urls_passed = async () => (await readFile(call_log, 'utf8')).split('\n')

  test('[node contract] GET /resolve through a ytdlp_path yt-dlp answers extractor and id and never the streaming url or http_headers (§2.4.2)', async () => {
    const response = await resolve(WATCH_URL)
    assert.equal(response.status, 200, response.body)
    assert.ok(!response.body.includes(STREAM_URL), `the response carries the streaming url: ${response.body}`)
    const entry = JSON.parse(response.body)
    assert.equal(entry.extractor, 'conformance')
    assert.equal(entry.id, 'conformance1')
    assert.ok(!('url' in entry), JSON.stringify(entry))
    assert.ok(!('http_headers' in entry), JSON.stringify(entry))
    const resolver_entry_fields = ['extractor', 'id', 'fulltitle', 'thumbnail', 'artist', 'alt_title', 'upload_date', 'webpage_url', 'duration']
    assert.deepEqual(Object.keys(entry).filter((field) => !resolver_entry_fields.includes(field)), [], `fields outside ResolverEntry: ${JSON.stringify(entry)}`)
    assert.ok((await urls_passed()).includes(WATCH_URL), 'the fake yt-dlp was never given the URL')
  })

  test('[node contract] GET /resolve through a ytdlp_path yt-dlp gives two spellings of one source the same (extractor, id), and refuses a record with no id (§2.4.2)', async () => {
    const [watch, short] = await Promise.all([resolve(WATCH_URL), resolve(SHORT_URL)])
    assert.equal(watch.status, 200, watch.body)
    assert.equal(short.status, 200, short.body)
    const pointer = (response) => {
      const { extractor, id } = JSON.parse(response.body)
      return { extractor, id }
    }
    assert.deepEqual(pointer(watch), { extractor: 'conformance', id: 'conformance1' })
    assert.deepEqual(pointer(short), pointer(watch))
    // A record with no id names no source pointer, so it is never served as
    // one: chapter 7 answers resolver output it cannot use with 502.
    const unidentified = await resolve(NO_ID_URL)
    assert_error({ status: unidentified.status, body: JSON.parse(unidentified.body) }, 502, 'RESOLVER_FAILED')
    const passed = await urls_passed()
    for (const url of [WATCH_URL, SHORT_URL, NO_ID_URL]) assert.ok(passed.includes(url), `the fake yt-dlp was never given ${url}`)
  })
})

// Last: a second own library makes an untargeted non-label write ambiguous.
describe('§3.6.1 own library create and retire', () => {
  test('§3.6.1 [MUST] POST /identity/libraries creates an address whose discriminator matches ^[0-9a-zA-Z-]*$ and is 1 to 64 characters', async () => {
    const created = assert_ok(await api.request('POST', '/identity/libraries', {}, { json: { name: 'Second' } }), 201)
    assert_library(created)
    assert.equal(created.library_type, 'recordstore')
    assert.equal(created.is_own, true)
    assert.equal(created.is_retired, false)
    assert.equal(created.name, 'Second')
    const match = /^\/record\/([^/]+)\/([^/]*)$/.exec(created.address)
    assert.ok(match !== null, `${created.address} is not /record/<cid>/<discriminator>`)
    const discriminator = match[2]
    assert.match(discriminator, DISCRIMINATOR_PATTERN)
    assert.ok(discriminator.length >= 1 && discriminator.length <= 64, `discriminator ${discriminator} is ${discriminator.length} characters`)
    const listed = assert_ok(await api.request('GET', '/identity/libraries'))
    assert.ok(listed.some((library) => library.address === created.address))
    assert.equal(assert_ok(await api.request('GET', '/libraries/{address}/about', { address: created.address })).name, 'Second')
    assert_error(await api.request('POST', '/identity/libraries', {}, { json: { name: '' } }), 400, 'VALIDATION_ERROR')
  })

  test('§7 DELETE /identity/libraries/{address} retires an own library, refuses the listens and labels libraries with 409, and an unknown one with 404', async () => {
    const created = assert_ok(await api.request('POST', '/identity/libraries', {}, { json: { name: 'Retiring' } }), 201)
    assert.equal((await api.request('DELETE', '/identity/libraries/{address}', { address: created.address })).status, 204)
    const retired = assert_ok(await api.request('GET', '/identity/libraries')).find((library) => library.address === created.address)
    assert.equal(retired.is_retired, true)
    assert_error(await api.request('POST', '/libraries/{address}/about', { address: created.address }, { json: { name: 'After' } }), 409, 'CONFLICT')
    for (const type of ['listens', 'labels']) {
      assert_error(await api.request('DELETE', '/identity/libraries/{address}', { address: library_of_type(type).address }), 409, 'CONFLICT')
    }
    assert_error(await api.request('DELETE', '/identity/libraries/{address}', { address: UNUSED_LIBRARY_ADDRESS }), 404, 'NOT_FOUND')
  })
})
