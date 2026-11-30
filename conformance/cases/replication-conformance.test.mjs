// Spec chapter 5 (and the replication rules of chapter 4) observed between
// two nodes on the isolated loopback network, through each node's chapter 7
// HTTP and WebSocket API only. Wall-clock rules become liveness checks with
// a generous bound, polled, never slept on. A rule that something does NOT
// happen is checked after two positive sentinel round-trips on a path that
// is still live, so the check never rests on a fixed wait; such absence
// checks remain best-effort and say so in their titles.

import assert from 'node:assert/strict'
import { openAsBlob } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { create_api_client } from '../harness/conformance-api-client.mjs'
import { F7_CHIRP_PATH, derive_audio_input, locate_ingest_toolchain } from '../harness/conformance-ingest-toolchain.mjs'
import { dial_address_of, start_loopback_node, wait_for_connected_peer } from '../harness/conformance-loopback-network.mjs'
import { create_temporary_directory, peer_binary_path, stop_every_node } from '../harness/conformance-node-process.mjs'

after(stop_every_node)

const LIVENESS_BOUND_MS = 30_000
const POLL_INTERVAL_MS = 250

// Polls `observe` until `accept` holds for what it returns, and returns
// that value; on timeout the error carries the last observation.
const eventually = async (description, observe, accept = (value) => Boolean(value), timeout_ms = LIVENESS_BOUND_MS) => {
  const started = performance.now()
  let last
  while (performance.now() - started < timeout_ms) {
    last = await observe()
    if (accept(last)) return last
    await delay(POLL_INTERVAL_MS)
  }
  throw new Error(`${description} did not happen within ${timeout_ms} ms; last observed: ${JSON.stringify(last)?.slice(0, 2000)}`)
}

const expect_status = (response, status, what) => {
  assert.equal(response.status, status, `${what}: ${JSON.stringify(response.body)?.slice(0, 1000)}`)
  return response.body
}

// The GET /libraries entry for an address, or undefined. The list is read
// rather than GET /libraries/{address}, which connects a library it reads.
const listed_library = async (client, address) =>
  expect_status(await client.request('GET', '/libraries'), 200, 'GET /libraries').find((library) => library.address === address)

const sorted = (values) => [...values].sort()
const same_heads = (left, right) => JSON.stringify(sorted(left)) === JSON.stringify(sorted(right))

const writer_heads = async (client, address) => (await listed_library(client, address)).heads

// Waits until the reader holds exactly the writer's heads for a library.
const wait_for_matching_heads = async (reader, writer, address, description) => {
  const heads = await writer_heads(writer, address)
  assert.ok(heads.length > 0, `the writer holds no heads for ${address}`)
  return await eventually(description, async () => await listed_library(reader, address),
    (library) => library !== undefined && same_heads(library.heads, heads))
}

const own_libraries_of = async (client) => {
  const libraries = expect_status(await client.request('GET', '/identity/libraries'), 200, 'GET /identity/libraries')
  const of_type = (type) => libraries.find((library) => library.library_type === type && !library.is_retired)?.address
  const identity = expect_status(await client.request('GET', '/identity'), 200, 'GET /identity')
  return {
    public_key: identity.public_key,
    recordstore: identity.own_library_address,
    listens: of_type('listens'),
    labels: of_type('labels')
  }
}

const peer_id_of = async (client) => expect_status(await client.request('GET', '/settings'), 200, 'GET /settings').peer_id

// Starts the writer's peer on the loopback network.
const start_writer = async ({ config = {}, data_directory, bootstrap = [] } = {}) => {
  const node = await start_loopback_node({ config, data_directory, network: { bootstrap } })
  return { node, client: create_api_client({ base_url: node.base_url }) }
}

// Starts a reader bootstrapped from the writer's address alone and waits
// until each lists the other in GET /peers. The reader runs from
// RECORD_NODE_PEER_BINARY when it is set, so every two-node case pairs the
// node under test (always the writer) with that implementation.
const start_reader_of = async (writer, { config = {} } = {}) => {
  const { peer_id: writer_peer_id, address } = await dial_address_of(writer.client)
  const node = await start_loopback_node({ config, binary: peer_binary_path(), network: { bootstrap: [address] } })
  const client = create_api_client({ base_url: node.base_url })
  const peer_id = await peer_id_of(client)
  await wait_for_connected_peer(client, writer_peer_id, { timeout_ms: LIVENESS_BOUND_MS })
  await wait_for_connected_peer(writer.client, peer_id, { timeout_ms: LIVENESS_BOUND_MS })
  return { node, client, peer_id, writer_peer_id, bootstrap_address: address }
}

// Starts a fresh writer and a reader that joins it, then waits for an
// announcement-borne state on the reader. Announcing on join is a SHOULD
// with no retry, and §5.3.3's join-time race admits the first one can be
// lost in the window after subscribe, so a miss restarts the reader once
// on the same data directory: its new RECORD join triggers a new
// announcement. A second miss fails.
const observe_after_join_with_one_rejoin = async (t, { prepare_writer, description, observe, accept }) => {
  const writer = await start_writer()
  try {
    const own = await own_libraries_of(writer.client)
    await prepare_writer?.(writer, own)
    let reader = await start_reader_of(writer)
    try {
      try {
        return { own, writer, value: await eventually(description, async () => await observe(reader, own), (value) => accept(value, own)) }
      } catch (first_miss) {
        t.diagnostic(`re-join fired: ${first_miss.message.slice(0, 200)}`)
        const { data_directory } = reader.node
        await reader.node.stop()
        const node = await start_loopback_node({ data_directory, binary: reader.node.binary, network: { bootstrap: [reader.bootstrap_address] } })
        reader = { ...reader, node, client: create_api_client({ base_url: node.base_url }) }
        await wait_for_connected_peer(reader.client, reader.writer_peer_id, { timeout_ms: LIVENESS_BOUND_MS })
        return { own, writer, value: await eventually(`${description} after one re-join`, async () => await observe(reader, own), (value) => accept(value, own)) }
      }
    } finally {
      await reader.node.stop()
    }
  } finally {
    await writer.node.stop()
  }
}

const link = async (client, address) => {
  const library = expect_status(await client.request('POST', '/libraries', {}, { json: { library_address: address } }), 200, `link ${address}`)
  assert.equal(library.address, address)
  assert.equal(library.is_linked, true)
  return library
}

const rename = async (client, address, name) => {
  const about = expect_status(await client.request('POST', '/libraries/{address}/about', { address }, { json: { name } }), 200, `rename ${address}`)
  assert.equal(about.name, name)
}

const tracks_in = async (client, address) =>
  expect_status(await client.request('GET', '/tracks', {}, { query: { library_addresses: address } }), 200, 'GET /tracks').items

// Imports one audio file into a library on the writer and returns the new
// track once the writer lists it; an import:error fails at once.
const import_track = async (client, library_address, path) => {
  const earlier = new Set((await tracks_in(client, library_address)).map((item) => item.id))
  const socket = await client.open_event_socket()
  try {
    const form = new FormData()
    form.append('files', await openAsBlob(path), 'track.flac')
    form.append('library_address', library_address)
    const { import_id } = expect_status(await client.request('POST', '/import/file', {}, { form }), 202, 'POST /import/file')
    // Closing the socket below fails this wait, which clears its timer.
    const failed = socket.wait_for_event('import:error', { matches: (payload) => payload?.import_id === import_id, timeout_ms: LIVENESS_BOUND_MS * 2 })
      .then((event) => { throw new Error(`import ${import_id} failed: ${JSON.stringify(event.payload)}`) }, () => undefined)
    const listed = eventually(`the writer listing the import ${import_id}`, async () => await tracks_in(client, library_address),
      (items) => items.some((item) => !earlier.has(item.id)))
    const items = await Promise.race([listed, failed])
    return items.find((item) => !earlier.has(item.id))
  } finally {
    await socket.close()
  }
}

// A rule that something does NOT happen is checked after two sentinel
// round-trips: a write to `address` that must reach the reader, twice. The
// absence that follows is still best-effort: the paused or excluded path
// could in principle be slower than two sentinels.
const two_sentinel_round_trips = async (reader, writer, address, write_sentinel, description) => {
  for (const round of [1, 2]) {
    await write_sentinel(round)
    await wait_for_matching_heads(reader, writer, address, `${description} (sentinel ${round})`)
  }
}

const audio_bytes = async (client, cid, headers = {}) =>
  await client.request('GET', '/audio/{cid}', { cid }, { headers, response_type: 'bytes' })

// The /api/ws events that report fetches, merges or index changes for a
// library: none may name a paused library until it connects again.
const REPLICATION_EVENT_TYPES = new Set(['library:replicate-progress', 'library:replicated', 'library:index-updated', 'track:added'])

const replication_events_for = (socket, address) =>
  socket.events.filter((event) => REPLICATION_EVENT_TYPES.has(event.type) && event.payload?.library_address === address)

const wait_until_disconnected = async (client, address) =>
  await eventually('the library reported disconnected', async () => await listed_library(client, address),
    (library) => library?.connected === false)

describe('§5 two linked nodes', () => {
  let toolchain
  let writer
  let reader
  let own
  let track
  const library_name = 'Conformance Library'
  const label = 'conformance-label'

  before(async () => {
    toolchain = await locate_ingest_toolchain()
    writer = await start_writer({ config: { ...toolchain }, data_directory: await create_temporary_directory('writer') })
    own = await own_libraries_of(writer.client)
    // Everything here is written before the reader joins, so it reaches the
    // reader only by the join-time paths: announcement and heads exchange.
    await rename(writer.client, own.recordstore, library_name)
    track = await import_track(writer.client, own.recordstore, F7_CHIRP_PATH)
    expect_status(await writer.client.request('POST', '/listens', {}, { json: { track_id: track.id, library_address: own.recordstore } }), 200, 'POST /listens')
    expect_status(await writer.client.request('PATCH', '/tracks/{id}/tags', { id: track.id }, { json: { add: [label] } }), 200, 'PATCH /tracks/{id}/tags')
    reader = await start_reader_of(writer)
  })

  after(async () => {
    await reader?.node.stop()
    await writer?.node.stop()
  })

  test('§5.2 [MUST] a node configured with only the other node\'s bootstrap address connects to it (GET /peers)', async () => {
    const reader_peers = expect_status(await reader.client.request('GET', '/peers'), 200, 'reader GET /peers')
    const writer_peers = expect_status(await writer.client.request('GET', '/peers'), 200, 'writer GET /peers')
    const writer_entry = reader_peers.find((peer) => peer.peer_id === reader.writer_peer_id)
    assert.ok(writer_entry !== undefined, JSON.stringify(reader_peers))
    assert.ok(Array.isArray(writer_entry.multiaddrs))
    assert.ok(writer_peers.some((peer) => peer.peer_id === reader.peer_id), JSON.stringify(writer_peers))
  })

  test('§5.4.1 [MUST] a node linking a library receives its existing entries within a liveness bound', async () => {
    await link(reader.client, own.recordstore)
    const library = await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the linked library reaching the writer\'s heads')
    assert.equal(library.is_linked, true)
    assert.equal(library.is_own, false)
  })

  test('§5.5 [MUST] a track written on one node reaches the node that links its library', async () => {
    const items = await eventually('the track listed on the reader', async () => await tracks_in(reader.client, own.recordstore),
      (listed) => listed.some((item) => item.id === track.id))
    const replicated = items.find((item) => item.id === track.id)
    assert.equal(replicated.content_cid, track.content_cid)
    assert.equal(replicated.audio_cid, track.audio_cid)
    assert.equal(replicated.audio_size_bytes, track.audio_size_bytes)
    assert.ok(replicated.library_addresses.includes(own.recordstore))
    assert.equal(replicated.have_track, false)
  })

  test('§2.6 a library\'s About record reaches the node that links it', async () => {
    const about = await eventually('the About name on the reader',
      async () => expect_status(await reader.client.request('GET', '/libraries/{address}/about', { address: own.recordstore }), 200, 'GET /libraries/{address}/about'),
      (body) => body.name === library_name)
    assert.equal(about.library_address, own.recordstore)
  })

  test('§4.9 a label record reaches the node that links the labels library', async () => {
    await link(reader.client, own.labels)
    await wait_for_matching_heads(reader.client, writer.client, own.labels, 'the linked labels library reaching the writer\'s heads')
    const page = await eventually('the label on the reader',
      async () => expect_status(await reader.client.request('GET', '/libraries/{address}/labels', { address: own.labels }), 200, 'GET /libraries/{address}/labels'),
      (body) => body.items.some((item) => item.track_id === track.id && item.tags.includes(label)))
    assert.equal(page.library_address, own.labels)
  })

  test('§2.7 a listen record reaches the node that links the listens library', async () => {
    await link(reader.client, own.listens)
    const library = await wait_for_matching_heads(reader.client, writer.client, own.listens, 'the linked listens library reaching the writer\'s heads')
    assert.equal(library.library_type, 'listens')
  })

  test('§4.6.1 [MUST] a track\'s audio is fetched and kept under the full replication policy', async () => {
    const policy = expect_status(await reader.client.request('GET', '/libraries/{address}/replication-policy', { address: own.recordstore }), 200, 'GET /libraries/{address}/replication-policy')
    assert.equal(policy.mode, 'full')
    await eventually('the audio blob held on the reader', async () => (await reader.client.request('HEAD', '/audio/{cid}', { cid: track.audio_cid })).status,
      (status) => status === 200)
    const original = await audio_bytes(writer.client, track.audio_cid)
    const replicated = await audio_bytes(reader.client, track.audio_cid)
    assert.equal(replicated.status, 200)
    assert.equal(replicated.body.length, track.audio_size_bytes)
    assert.deepEqual(replicated.body, original.body)
  })

  test('§5.4.1 [MUST] a new entry on the writer reaches the linked node within a liveness bound', async () => {
    const name = 'Renamed While Linked'
    await rename(writer.client, own.recordstore, name)
    await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the new entry reaching the reader')
    const about = expect_status(await reader.client.request('GET', '/libraries/{address}/about', { address: own.recordstore }), 200, 'GET /libraries/{address}/about')
    assert.equal(about.name, name)
  })

  test('§5.4.4 [MUST] a disconnected library stays listed with its tracks, takes no entries while paused (best-effort: checked after two sentinel round-trips) and catches up on connect', async () => {
    const before_pause = (await listed_library(reader.client, own.recordstore)).heads
    expect_status(await reader.client.request('POST', '/libraries/{address}/disconnect', { address: own.recordstore }), 202, 'POST /libraries/{address}/disconnect')
    const paused = await wait_until_disconnected(reader.client, own.recordstore)
    assert.equal(paused.is_linked, true)
    assert.equal(paused.track_count, 1)
    assert.ok((await tracks_in(reader.client, own.recordstore)).some((item) => item.id === track.id))

    // A write to the paused library, then two to a still-connected library
    // as sentinels: once both land, the paused one must not have, and no
    // fetch, merge or index event may have named it.
    const events = await reader.client.open_event_socket()
    try {
      const name = 'Renamed While Paused'
      await rename(writer.client, own.recordstore, name)
      await two_sentinel_round_trips(reader.client, writer.client, own.listens, async () => {
        expect_status(await writer.client.request('POST', '/listens', {}, { json: { track_id: track.id, library_address: own.recordstore } }), 200, 'POST /listens')
      }, 'the sentinel listen reaching the reader')
      const still_paused = await listed_library(reader.client, own.recordstore)
      assert.ok(same_heads(still_paused.heads, before_pause), 'the paused library took new entries')
      assert.equal(still_paused.connected, false)
      assert.deepEqual(replication_events_for(events, own.recordstore), [], 'the paused library reported fetch, merge or index activity')

      expect_status(await reader.client.request('POST', '/libraries/{address}/connect', { address: own.recordstore }), 202, 'POST /libraries/{address}/connect')
      await events.wait_for_event('library:replicated', { matches: (payload) => payload?.library_address === own.recordstore, timeout_ms: LIVENESS_BOUND_MS })
      const resumed = await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the resumed library catching up')
      assert.equal(resumed.connected, true)
      const about = expect_status(await reader.client.request('GET', '/libraries/{address}/about', { address: own.recordstore }), 200, 'GET /libraries/{address}/about')
      assert.equal(about.name, name)
    } finally {
      await events.close()
    }
  })

  test('§5.4.4 [MUST] an entry written on a node to a library it has disconnected reaches the library\'s writer only after connect (best-effort: checked after two sentinel round-trips)', async () => {
    // The writer grants the reader's key update_about, and links the
    // reader's own library, whose entries serve as sentinels in the
    // reader-to-writer direction.
    const reader_own = await own_libraries_of(reader.client)
    const capability = expect_status(await writer.client.request('POST', '/libraries/{address}/capabilities', { address: own.recordstore },
      { json: { grantee: { type: 'key', key: reader_own.public_key }, actions: ['library.update_about'] } }), 201, 'POST /libraries/{address}/capabilities')
    await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the capability reaching the reader')
    await rename(reader.client, reader_own.recordstore, 'Reader Library')
    await link(writer.client, reader_own.recordstore)
    await wait_for_matching_heads(writer.client, reader.client, reader_own.recordstore, 'the reader\'s own library reaching the writer')

    expect_status(await reader.client.request('POST', '/libraries/{address}/disconnect', { address: own.recordstore }), 202, 'POST /libraries/{address}/disconnect')
    await wait_until_disconnected(reader.client, own.recordstore)
    const writer_heads_before = await writer_heads(writer.client, own.recordstore)

    const name = 'Renamed By Grantee While Paused'
    const about = expect_status(await reader.client.request('POST', '/libraries/{address}/about', { address: own.recordstore },
      { json: { name, capability_id: capability.capability_id } }), 200, 'the grantee\'s POST /libraries/{address}/about')
    assert.equal(about.name, name)
    const reader_heads = (await listed_library(reader.client, own.recordstore)).heads
    assert.ok(!same_heads(reader_heads, writer_heads_before), 'the paused library did not take the local write')

    await two_sentinel_round_trips(writer.client, reader.client, reader_own.recordstore, async (round) => {
      await rename(reader.client, reader_own.recordstore, `Reader Sentinel ${round}`)
    }, 'the reader\'s sentinel entry reaching the writer')
    assert.ok(same_heads(await writer_heads(writer.client, own.recordstore), writer_heads_before), 'the writer took an entry the paused node wrote')

    expect_status(await reader.client.request('POST', '/libraries/{address}/connect', { address: own.recordstore }), 202, 'POST /libraries/{address}/connect')
    await wait_for_matching_heads(writer.client, reader.client, own.recordstore, 'the paused node\'s entry reaching the writer after connect')
    const on_writer = expect_status(await writer.client.request('GET', '/libraries/{address}/about', { address: own.recordstore }), 200, 'GET /libraries/{address}/about')
    assert.equal(on_writer.name, name)
  })

  // The two §5.4.5 cases share one stop-and-restart of the writer: the
  // first drives it, the second reads the events the reader sent meanwhile.
  let reader_events

  test('§5.4.5 [MUST] a linked library keeps its tracks while its writer is stopped and catches up after the writer restarts', async () => {
    reader_events = await reader.client.open_event_socket()
    const { exit_code } = await writer.node.stop()
    assert.equal(exit_code, 0, writer.node.describe())
    await eventually('the reader dropping the stopped writer from GET /peers',
      async () => expect_status(await reader.client.request('GET', '/peers'), 200, 'GET /peers'),
      (peers) => !peers.some((peer) => peer.peer_id === reader.writer_peer_id))

    const while_stopped = await listed_library(reader.client, own.recordstore)
    assert.ok(while_stopped !== undefined, 'the library is no longer listed while its writer is stopped')
    assert.equal(while_stopped.is_linked, true)
    assert.equal(while_stopped.track_count, 1)
    assert.ok((await tracks_in(reader.client, own.recordstore)).some((item) => item.id === track.id))

    const reader_address = (await dial_address_of(reader.client)).address
    writer = await start_writer({ config: { ...toolchain }, data_directory: writer.node.data_directory, bootstrap: [reader_address] })
    assert.equal(await peer_id_of(writer.client), reader.writer_peer_id)
    await wait_for_connected_peer(reader.client, reader.writer_peer_id, { timeout_ms: LIVENESS_BOUND_MS })

    const name = 'Renamed After Restart'
    await rename(writer.client, own.recordstore, name)
    await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the restarted writer\'s entry reaching the reader')
    const about = expect_status(await reader.client.request('GET', '/libraries/{address}/about', { address: own.recordstore }), 200, 'GET /libraries/{address}/about')
    assert.equal(about.name, name)
  })

  test('§5.4.5 [MUST] a stopped writer causes no library:unlinked or track:removed event and the library stays linked', async () => {
    assert.ok(reader_events !== undefined, 'the stop-and-restart case did not run')
    await reader_events.close()
    const removals = reader_events.events.filter((event) =>
      (event.type === 'library:unlinked' || event.type === 'track:removed') && event.payload?.library_address === own.recordstore)
    assert.deepEqual(removals, [])
    const library = await listed_library(reader.client, own.recordstore)
    assert.equal(library.is_linked, true)
    assert.equal(library.track_count, 1)
  })

  test('§5.4.4 unlinking a library stops its replication (best-effort: checked after two sentinel round-trips)', async () => {
    const events = await reader.client.open_event_socket()
    try {
      expect_status(await reader.client.request('DELETE', '/libraries/{address}', { address: own.listens }), 204, 'DELETE /libraries/{address}')
      await events.wait_for_event('library:unlinked', { matches: (payload) => payload.library_address === own.listens, timeout_ms: LIVENESS_BOUND_MS })
    } finally {
      await events.close()
    }
    // A write to the unlinked library, then two to a still-linked library
    // as sentinels: once both land, the unlinked one must not have.
    expect_status(await writer.client.request('POST', '/listens', {}, { json: { track_id: track.id, library_address: own.recordstore } }), 200, 'POST /listens')
    const unlinked_heads = await writer_heads(writer.client, own.listens)
    await two_sentinel_round_trips(reader.client, writer.client, own.recordstore, async (round) => {
      await rename(writer.client, own.recordstore, `Renamed After Unlink ${round}`)
    }, 'the sentinel entry reaching the reader')
    const after_unlink = await listed_library(reader.client, own.listens)
    assert.ok(after_unlink === undefined || after_unlink.is_linked === false, JSON.stringify(after_unlink))
    assert.ok(after_unlink === undefined || !same_heads(after_unlink.heads, unlinked_heads), 'the unlinked library took the new listen')
  })
})

describe('§5.3 announcements on join, each on a fresh pairing', () => {
  test('§5.3.3 [SHOULD] a node lists the other node\'s own library in GET /peers within a liveness bound of joining', async (t) => {
    const { own, value: entry } = await observe_after_join_with_one_rejoin(t, {
      description: 'the reader listing the writer\'s own library in GET /peers',
      observe: async (reader) => expect_status(await reader.client.request('GET', '/peers'), 200, 'GET /peers').find((peer) => peer.peer_id === reader.writer_peer_id),
      accept: (peer, own) => peer?.library_addresses?.includes(own.recordstore)
    })
    // §5.3.2: listens and labels libraries are never announced.
    assert.ok(!entry.library_addresses.includes(own.listens), JSON.stringify(entry))
    assert.ok(!entry.library_addresses.includes(own.labels), JSON.stringify(entry))
  })

  test('§5.3.2 [SHOULD] a library owner\'s profile reaches a joining node in the other node\'s announcement', async (t) => {
    const name = 'Conformance Announced Owner'
    const { own, value: profile } = await observe_after_join_with_one_rejoin(t, {
      prepare_writer: async (writer, own) => {
        expect_status(await writer.client.request('PUT', '/identity/profile', {}, { json: { name } }), 200, 'PUT /identity/profile')
        await rename(writer.client, own.recordstore, 'Conformance Announced Library')
      },
      description: 'the owner profile on the reader',
      observe: async (reader, own) => await reader.client.request('GET', '/libraries/{address}/profile', { address: own.recordstore }),
      accept: (response) => response.status === 200 && response.body.name === name
    })
    assert.equal(profile.body.public_key, own.public_key)
  })
})

describe('§5.3 a writer with announce off', () => {
  let writer
  let reader
  let own

  before(async () => {
    writer = await start_writer({ config: { announce: false } })
    own = await own_libraries_of(writer.client)
    await rename(writer.client, own.recordstore, 'Unannounced Library')
    reader = await start_reader_of(writer)
  })

  after(async () => {
    await reader?.node.stop()
    await writer?.node.stop()
  })

  test('§5.3.3 [MUST] a node linking a library whose writer has announce off still replicates it', async () => {
    await link(reader.client, own.recordstore)
    await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the unannounced library reaching the writer\'s heads')
    const about = expect_status(await reader.client.request('GET', '/libraries/{address}/about', { address: own.recordstore }), 200, 'GET /libraries/{address}/about')
    assert.equal(about.name, 'Unannounced Library')
  })

  test('a node with announce off is listed by its peer with no library addresses', async () => {
    // Sentinel: the library has replicated, so traffic from the writer has
    // reached the reader well after the join an announcement would follow.
    // The case before links the library; link it here only if it did not.
    if ((await listed_library(reader.client, own.recordstore))?.is_linked !== true) await link(reader.client, own.recordstore)
    await wait_for_matching_heads(reader.client, writer.client, own.recordstore, 'the unannounced library reaching the writer\'s heads')
    const peers = expect_status(await reader.client.request('GET', '/peers'), 200, 'GET /peers')
    const entry = peers.find((peer) => peer.peer_id === reader.writer_peer_id)
    assert.ok(entry !== undefined, JSON.stringify(peers))
    assert.deepEqual(entry.library_addresses ?? [], [])
  })
})

describe('§5.2 content-network discovery', () => {
  test('§5.2 [MUST] with the DHT on, a node bootstrapped from one peer comes to list a third node bootstrapped from that same peer (GET /peers)', async () => {
    // B and C know only A's address; B can learn of C only by discovery.
    const first = await start_loopback_node({ network: { dht: true } })
    try {
      const first_client = create_api_client({ base_url: first.base_url })
      const { peer_id: first_peer_id, address } = await dial_address_of(first_client)
      // With RECORD_NODE_PEER_BINARY set, the second node is the peer
      // implementation, so it discovers a node under test through another.
      const start_bootstrapped = async (binary) => {
        const node = await start_loopback_node({ binary, network: { dht: true, bootstrap: [address] } })
        const client = create_api_client({ base_url: node.base_url })
        await wait_for_connected_peer(client, first_peer_id, { timeout_ms: LIVENESS_BOUND_MS })
        return { node, client, peer_id: await peer_id_of(client) }
      }
      const second = await start_bootstrapped(peer_binary_path())
      const third = await start_bootstrapped()
      try {
        await eventually('the second node listing the third in GET /peers',
          async () => expect_status(await second.client.request('GET', '/peers'), 200, 'GET /peers'),
          (peers) => peers.some((peer) => peer.peer_id === third.peer_id))
      } finally {
        await third.node.stop()
        await second.node.stop()
      }
    } finally {
      await first.stop()
    }
  })
})

describe('§4.6.1 a library under the index_only replication policy', () => {
  let writer
  let reader
  let index_only_address
  let full_address
  const inputs = {}

  before(async () => {
    const toolchain = await locate_ingest_toolchain()
    // Three inputs with distinct audio, so each track has its own audio CID:
    // the index_only track's, and one per full-library sentinel.
    const directory = await create_temporary_directory('index-only-inputs')
    inputs.index_only = await derive_audio_input({ ffmpeg_path: toolchain.ffmpeg_path, output_path: join(directory, 'reversed.flac'), ffmpeg_arguments: ['-af', 'areverse', '-c:a', 'flac'] })
    inputs.full = [
      F7_CHIRP_PATH,
      await derive_audio_input({ ffmpeg_path: toolchain.ffmpeg_path, output_path: join(directory, 'chirp-then-reversed.flac'), ffmpeg_arguments: ['-filter_complex', '[0:a]asplit[a][b];[b]areverse[r];[a][r]concat=n=2:v=0:a=1', '-c:a', 'flac'] })
    ]
    writer = await start_writer({ config: { ...toolchain } })
    index_only_address = (await own_libraries_of(writer.client)).recordstore
    full_address = expect_status(await writer.client.request('POST', '/identity/libraries', {}, { json: { name: 'Conformance Full Library' } }), 201, 'POST /identity/libraries').address
    reader = await start_reader_of(writer)
  })

  after(async () => {
    await reader?.node.stop()
    await writer?.node.stop()
  })

  test('§4.6.1 [MUST] a track\'s audio is not fetched proactively under index_only (best-effort: checked after two sentinel round-trips) and is fetched on a range request', async () => {
    // Linked and set to index_only before the track exists, so no full-mode
    // fetch can have run for it.
    await link(reader.client, index_only_address)
    const policy = expect_status(await reader.client.request('PUT', '/libraries/{address}/replication-policy', { address: index_only_address }, { json: { mode: 'index_only' } }), 200, 'PUT /libraries/{address}/replication-policy')
    assert.equal(policy.mode, 'index_only')
    assert.equal(policy.filter, null)
    assert.equal(policy.connected, true)
    const stored = expect_status(await reader.client.request('GET', '/libraries/{address}/replication-policy', { address: index_only_address }), 200, 'GET /libraries/{address}/replication-policy')
    assert.equal(stored.mode, 'index_only')
    await link(reader.client, full_address)
    assert.equal(expect_status(await reader.client.request('GET', '/libraries/{address}/replication-policy', { address: full_address }), 200, 'GET /libraries/{address}/replication-policy').mode, 'full')

    const track = await import_track(writer.client, index_only_address, inputs.index_only)
    await eventually('the track listed on the reader', async () => await tracks_in(reader.client, index_only_address),
      (items) => items.some((item) => item.id === track.id))
    // Sentinels on the blob path a wrongful prefetch would use: two tracks
    // in the full library, each held on the reader once its audio arrives.
    for (const [round, input] of inputs.full.entries()) {
      const sentinel = await import_track(writer.client, full_address, input)
      assert.notEqual(sentinel.audio_cid, track.audio_cid)
      await eventually(`the full library's audio held on the reader (sentinel ${round + 1})`,
        async () => (await reader.client.request('HEAD', '/audio/{cid}', { cid: sentinel.audio_cid })).status, (status) => status === 200)
    }
    assert.equal((await reader.client.request('HEAD', '/audio/{cid}', { cid: track.audio_cid })).status, 404,
      'the reader holds the audio of an index_only track it was never asked for')

    const range = { range: 'bytes=0-1023' }
    const original = await audio_bytes(writer.client, track.audio_cid, range)
    assert.equal(original.status, 206)
    const fetched = await audio_bytes(reader.client, track.audio_cid, range)
    assert.equal(fetched.status, 206, `range fetch on demand answered ${fetched.status}`)
    assert.equal(fetched.headers.get('content-range'), `bytes 0-1023/${track.audio_size_bytes}`)
    assert.equal(fetched.body.length, 1024)
    assert.deepEqual(fetched.body, original.body)
  })
})

