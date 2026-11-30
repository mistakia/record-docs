// Spec section 8.4 (spawn, readiness, shutdown, the data-directory lock)
// and the node contract beyond the spec's two flags: every --config key the
// canonical node, the VPS node and record-app rely on, exit statuses, and
// the census. Every node runs with `network: false` or on the loopback
// network, except the one opt-in case that starts a node without a config.

import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'

import { create_api_client } from '../harness/conformance-api-client.mjs'
import { locate_ingest_toolchain } from '../harness/conformance-ingest-toolchain.mjs'
import { dial_address_of, loopback_network_config, start_loopback_node, start_paired_nodes } from '../harness/conformance-loopback-network.mjs'
import {
  EXIT_STATUS_DATA_DIRECTORY_LOCKED,
  READINESS_TIMEOUT_MS,
  SHUTDOWN_GRACE_MS,
  create_temporary_directory,
  find_free_port,
  launch_node,
  run_node_command,
  start_node,
  stop_every_node
} from '../harness/conformance-node-process.mjs'

after(stop_every_node)

// Syntactically valid values that name nothing the suite runs: a library
// address and a peer id nobody holds.
const UNUSED_LIBRARY_ADDRESS = '/record/zBwWX6eaeb5ZhToR5AL62215fMiLTZYAtYpnDcBCebF4PJiLWK2n8MnGCArMMZc3nbLvaCGsg51etXpMrdVH5rgd9DUf8/library'
const UNUSED_PEER_ID = '12D3KooWBHrCo5xTawwfZfhVpq1szwGCkbu5QaTqh3yq2yJ9w4ph'
const UNUSED_ACCESS_TOKEN_ID = '0123456789ab'

const isolated = (config = {}) => ({ network: false, ...config })
const on_loopback = (network = {}, config = {}) => ({ ...config, network: loopback_network_config(network) })

const settings_of = async (node) => (await create_api_client({ base_url: node.base_url }).request('GET', '/settings')).body

const start_and_stop = async (options) => {
  const node = await start_node(options)
  const settings = await settings_of(node)
  assert.equal(typeof settings.peer_id, 'string')
  const { exit_code } = await node.stop()
  assert.equal(exit_code, 0, node.describe())
  return settings
}

const expect_start_failure = async (config) => {
  const node = await launch_node({ config })
  const { exit_code } = await node.wait_for_exit()
  assert.equal(exit_code, 1, node.describe())
}

const file_names_under = async (directory) => (await readdir(directory, { recursive: true })).sort()

// The directory's names once two listings a poll interval apart agree, so a
// holder still settling after readiness is not mistaken for the refused node.
const settled_file_names_under = async (directory, { interval_ms = 500, timeout_ms = 30_000 } = {}) => {
  const started = performance.now()
  let previous = await file_names_under(directory)
  for (;;) {
    await delay(interval_ms)
    const current = await file_names_under(directory)
    if (isDeepStrictEqual(current, previous)) return current
    if (performance.now() - started > timeout_ms) throw new Error(`${directory} kept changing for ${timeout_ms} ms`)
    previous = current
  }
}

describe('§8.4 node lifecycle', () => {
  test('§8.4.3 [MUST] a node started with --port and --data-dir answers GET /settings with 200 within 30 s', async () => {
    const node = await start_node({ config: isolated() })
    assert.ok(node.ready_elapsed_ms < READINESS_TIMEOUT_MS)
    await node.stop()
  })

  test('§8.4.5 [MUST] a node exits 0 within 10 s of SIGTERM', async () => {
    const node = await start_node({ config: isolated() })
    const { exit_code, forced, elapsed_ms } = await node.stop()
    assert.equal(forced, false, `the node ignored SIGTERM for ${SHUTDOWN_GRACE_MS} ms`)
    assert.ok(elapsed_ms < SHUTDOWN_GRACE_MS)
    assert.equal(exit_code, 0, node.describe())
  })

  test('§8.4.6 [MUST] a node refused a held data directory exits 75 and leaves the directory\'s file names unchanged', async () => {
    const holder = await start_node({ config: isolated() })
    // Names only, so the holder's own writes to existing files do not count.
    const names_before = await settled_file_names_under(holder.data_directory)
    const refused = await launch_node({ config: isolated(), data_directory: holder.data_directory })
    const { exit_code } = await refused.wait_for_exit()
    assert.equal(exit_code, EXIT_STATUS_DATA_DIRECTORY_LOCKED, refused.describe())
    assert.deepEqual(await file_names_under(holder.data_directory), names_before)
    assert.ok((await settings_of(holder)).peer_id.length > 0, 'the holder stopped answering')
    await holder.stop()
  })

  test('§8.4.6 [MUST] a node starts on a data directory whose holder was killed with SIGKILL', async () => {
    const holder = await start_node({ config: isolated() })
    const { peer_id } = await settings_of(holder)
    await holder.kill()
    const successor = await start_node({ config: isolated(), data_directory: holder.data_directory })
    assert.equal((await settings_of(successor)).peer_id, peer_id)
    await successor.stop()
  })

  test('[node contract] a start failure other than a held data directory exits 1', async () => {
    await expect_start_failure(isolated({ announce: 'yes' }))
    await expect_start_failure(isolated({ heads_interval_ms: 10 }))
  })
})

describe('§8.4.2 node contract: unknown config keys', () => {
  // Peer keys share the top level of the config file with the node keys.
  const unknown_key_configs = {
    'at the top level': isolated({ unknown_conformance_key: true }),
    'inside remote_listener': isolated({ remote_listener: { host: '127.0.0.1', port: 0, unknown_conformance_key: true } }),
    'inside network': on_loopback({ unknown_conformance_key: true }),
    'inside network.mainline_rendezvous': on_loopback({ mainline_rendezvous: { unknown_conformance_key: true } }),
    'inside network.relay_server': on_loopback({ relay_server: { unknown_conformance_key: true } }),
    'inside network.tor': on_loopback({ mode: 'masked', listen: [], bootstrap: [], tor: { socks_address: '127.0.0.1:9', unknown_conformance_key: true } })
  }
  for (const [level, config] of Object.entries(unknown_key_configs)) {
    test(`[node contract] an unknown config key ${level} makes the node exit 1`, async () => {
      await expect_start_failure(config)
    })
  }
})

describe('§8.4.2 node contract: every config key is accepted', () => {
  let toolchain
  const located_toolchain = async () => {
    toolchain ??= locate_ingest_toolchain()
    return await toolchain
  }
  // Each entry builds the whole config for one key; the node must start on it.
  const accepted_configs = {
    port: async () => isolated({ port: await find_free_port() }),
    host: async () => isolated({ host: '127.0.0.1' }),
    cors_origins: async () => isolated({ cors_origins: ['http://localhost:5173'] }),
    remote_listener: async () => isolated({ remote_listener: { host: '127.0.0.1', port: await find_free_port() } }),
    managed_label_libraries: async () => isolated({ managed_label_libraries: { [UNUSED_LIBRARY_ADDRESS]: UNUSED_ACCESS_TOKEN_ID } }),
    node_url: async () => isolated({ node_url: 'http://127.0.0.1:4100' }),
    local_network_advertisement: async () => isolated({ node_url: `http://127.0.0.1:${await find_free_port()}`, local_network_advertisement: true }),
    data_dir: async () => isolated({ data_dir: await create_temporary_directory('config-data') }),
    index_dir: async () => isolated({ index_dir: await create_temporary_directory('index') }),
    ytdlp_path: async () => isolated({ ytdlp_path: 'yt-dlp' }),
    ffmpeg_path: async () => isolated({ ffmpeg_path: (await located_toolchain()).ffmpeg_path }),
    fpcalc_path: async () => isolated({ fpcalc_path: (await located_toolchain()).fpcalc_path }),
    allow_toolchain_mismatch: async () => isolated({ allow_toolchain_mismatch: false }),
    ingest_prepare_concurrency: async () => isolated({ ingest_prepare_concurrency: 2 }),
    traversal_concurrency: async () => isolated({ traversal_concurrency: 2 }),
    traversal_timeout_ms: async () => isolated({ traversal_timeout_ms: 5000 }),
    audio_fetch_timeout_ms: async () => isolated({ audio_fetch_timeout_ms: 5000 }),
    audio_cache_max_bytes: async () => isolated({ audio_cache_max_bytes: 1024 * 1024 }),
    blob_fetch_timeout_ms: async () => isolated({ blob_fetch_timeout_ms: 60_000 }),
    heads_interval_ms: async () => isolated({ heads_interval_ms: 2000 }),
    announce_interval_ms: async () => isolated({ announce_interval_ms: 10_000 }),
    announce: async () => isolated({ announce: false }),
    network: async () => on_loopback(),
    census: async () => on_loopback({}, { census: true }),
    'network.mode': async () => on_loopback({ mode: 'public' }),
    'network.listen': async () => on_loopback({ listen: ['/ip4/127.0.0.1/tcp/0'] }),
    'network.announce_addresses': async () => on_loopback({ announce_addresses: ['/ip4/127.0.0.1/tcp/4001'] }),
    'network.bootstrap': async () => on_loopback({ bootstrap: [`/ip4/127.0.0.1/tcp/${await find_free_port()}/p2p/${UNUSED_PEER_ID}`] }),
    'network.mdns': async () => on_loopback({ mdns: false }),
    'network.dht': async () => on_loopback({ dht: false }),
    'network.upnp': async () => on_loopback({ upnp: false }),
    // A loopback mainline DHT router nobody runs keeps the rendezvous off the public DHT.
    'network.mainline_rendezvous': async () => on_loopback({ mainline_rendezvous: { dht_bootstrap: [`127.0.0.1:${await find_free_port()}`], port: 0, lookup_interval_ms: 60_000, dial_private: true } }),
    'network.relay_server': async () => on_loopback({ relay_server: { allowed_peer_ids: [UNUSED_PEER_ID] } }),
    // Masked mode with a Tor SOCKS address nobody listens on: the node still
    // starts, and with an empty bootstrap it dials nothing.
    'network.tor': async () => on_loopback({ mode: 'masked', listen: [], bootstrap: [], dht: false, tor: { socks_address: `127.0.0.1:${await find_free_port()}` } }),
    'network.peer_allowlist': async () => on_loopback({ peer_allowlist: [UNUSED_PEER_ID] })
    // network.relay_address is accepted only with a reachable relay; the relayed-mode case below covers it.
  }
  for (const [key, build_config] of Object.entries(accepted_configs)) {
    test(`[node contract] config key ${key} is accepted and the node starts`, async () => {
      await start_and_stop({ config: await build_config() })
    })
  }
})

describe('§8.4.2 node contract: config key effects', () => {
  test('[node contract] --port overrides the config port', async () => {
    const config_port = await find_free_port()
    const node = await start_node({ config: isolated({ port: config_port }), excluded_ports: [config_port] })
    assert.notEqual(node.port, config_port)
    await assert.rejects(fetch(`http://127.0.0.1:${config_port}/api/settings`))
    await node.stop()
  })

  test('[node contract] config port binds the API there when --port is absent', async () => {
    const port = await find_free_port()
    const node = await start_node({ config: isolated({ port }), port, pass_port: false })
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/settings`)).status, 200)
    await node.stop()
  })

  test('[node contract] config data_dir holds the node\'s data when --data-dir is absent', async () => {
    const data_dir = await create_temporary_directory('config-data')
    const node = await start_node({ config: isolated({ data_dir }), pass_data_directory: false })
    assert.ok((await readdir(data_dir)).length > 0)
    assert.equal((await readdir(node.data_directory)).length, 0)
    await node.stop()
  })

  // Needs 127.0.0.2 to be a loopback address, as on Linux by default.
  test('[node contract] config host binds the API on that address only', async () => {
    const port = await find_free_port('127.0.0.2')
    const node = await start_node({ config: isolated({ host: '127.0.0.2' }), host: '127.0.0.2', port })
    assert.equal((await fetch(`http://127.0.0.2:${port}/api/settings`)).status, 200)
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/settings`))
    await node.stop()
  })

  test('[node contract] config index_dir takes the derived stores, and none of its files appears under data_dir', async () => {
    const index_dir = await create_temporary_directory('index')
    const node = await start_node({ config: isolated({ index_dir }) })
    await node.stop()
    const index_names = await readdir(index_dir)
    assert.ok(index_names.length > 0, 'nothing was written under index_dir')
    const data_names = new Set(await file_names_under(node.data_directory))
    assert.deepEqual(index_names.filter((name) => data_names.has(name)), [])
  })

  test('[node contract] config remote_listener serves the API on its address and requires a bearer token there', async () => {
    const data_directory = await create_temporary_directory('data')
    const issued = await run_node_command(['token', 'issue', '--label', 'remote-listener-case', '--data-dir', data_directory])
    assert.equal(issued.exit_code, 0, issued.stderr)
    const token = issued.stdout.trim()
    const remote_port = await find_free_port()
    const node = await start_node({ config: isolated({ remote_listener: { host: '127.0.0.1', port: remote_port } }), data_directory })
    const remote = create_api_client({ base_url: `http://127.0.0.1:${remote_port}/api` })
    assert.equal((await remote.request('GET', '/settings')).status, 401)
    assert.equal((await remote.request('GET', '/settings', {}, { token: 'not-an-issued-token' })).status, 401)
    assert.equal((await remote.request('GET', '/settings', {}, { token })).status, 200)
    assert.equal((await create_api_client({ base_url: node.base_url }).request('GET', '/settings')).status, 200)
    await node.stop()
  })

  test('[node contract] config network.bootstrap connects the node to the named loopback peer', async () => {
    const { first_node, second_node } = await start_paired_nodes()
    await second_node.stop()
    await first_node.stop()
  })

  test('[node contract] config network.relay_address is accepted and a relayed node reserves on a loopback node running relay_server', async () => {
    const relay = await start_loopback_node({ network: { relay_server: { allowed_peer_ids: [] } } })
    const relay_client = create_api_client({ base_url: relay.base_url })
    const { peer_id: relay_peer_id, address } = await dial_address_of(relay_client)
    const relayed = await start_node({ config: { network: { mode: 'relayed', relay_address: address, dht: false } } })
    const relayed_client = create_api_client({ base_url: relayed.base_url })
    const started = performance.now()
    let settings = await settings_of(relayed)
    while (!settings.addresses?.some((candidate) => candidate.includes(`/p2p/${relay_peer_id}/p2p-circuit`)) && performance.now() - started < 30_000) {
      await delay(250)
      settings = await settings_of(relayed)
    }
    assert.equal(settings.network_mode, 'relayed')
    assert.ok(settings.addresses.length > 0, 'the relayed node advertises no address')
    assert.ok(settings.addresses.every((candidate) => candidate.includes(`/p2p/${relay_peer_id}/p2p-circuit`)), `addresses not on the relay's circuit: ${settings.addresses.join(', ')}`)
    const { body: relay_peers } = await relay_client.request('GET', '/peers')
    assert.ok(relay_peers.some((peer) => peer.peer_id === settings.peer_id))
    assert.ok((await relayed_client.request('GET', '/peers')).body.some((peer) => peer.peer_id === relay_peer_id))
    await relayed.stop()
    await relay.stop()
  })

  test('[node contract] config census makes GET /network-census answer and writes under <data_dir>/census', async () => {
    const node = await start_loopback_node({ config: { census: true } })
    const { status, body } = await create_api_client({ base_url: node.base_url }).request('GET', '/network-census')
    assert.equal(status, 200)
    assert.match(body.date, /^\d{4}-\d{2}-\d{2}$/)
    const { exit_code } = await node.stop()
    assert.equal(exit_code, 0)
    assert.ok((await readdir(join(node.data_directory, 'census'))).length > 0, 'no census file under <data_dir>/census')
  })
})

describe('§8.4.2 without --config', () => {
  // A node on its defaults joins the live Record network and its census, so
  // this case runs only when the operator opts in.
  const allowed = process.env.RECORD_CONFORMANCE_ALLOW_PUBLIC_NETWORK === '1'
  test('§8.4.2 [MUST] a node started with only --port and --data-dir becomes ready and exits 0 on SIGTERM', {
    skip: allowed ? false : 'joins the public network; set RECORD_CONFORMANCE_ALLOW_PUBLIC_NETWORK=1 to run'
  }, async () => {
    await start_and_stop({ config: undefined })
  })
})
