// An isolated libp2p network on loopback: TCP on 127.0.0.1 only, with mDNS,
// the DHT, UPnP, the mainline rendezvous and the relay server off, so no
// node the suite starts can reach the live Record network. Nodes find each
// other only through `bootstrap`, which the pairing helper fills in.

import { setTimeout as delay } from 'node:timers/promises'

import { create_api_client } from './conformance-api-client.mjs'
import { start_node } from './conformance-node-process.mjs'

export const LOOPBACK_NETWORK = Object.freeze({
  mode: 'public',
  listen: Object.freeze(['/ip4/127.0.0.1/tcp/0']),
  announce_addresses: Object.freeze([]),
  bootstrap: Object.freeze([]),
  mdns: false,
  dht: false,
  upnp: false,
  mainline_rendezvous: false,
  relay_server: false
})

export const loopback_network_config = (overrides = {}) => ({ ...LOOPBACK_NETWORK, ...overrides })

export const start_loopback_node = async ({ config = {}, network = {}, ...options } = {}) =>
  await start_node({ ...options, config: { ...config, network: loopback_network_config(network) } })

// A multiaddr another node can dial, ending in /p2p/<peer id>.
export const dial_address_of = async (client) => {
  const { body: settings } = await client.request('GET', '/settings')
  const address = settings.addresses?.find((candidate) => candidate.includes('/tcp/') && !candidate.includes('/p2p-circuit'))
  if (address === undefined) throw new Error(`peer ${settings.peer_id} listens on no TCP address`)
  return { peer_id: settings.peer_id, address: address.includes('/p2p/') ? address : `${address}/p2p/${settings.peer_id}` }
}

export const wait_for_connected_peer = async (client, peer_id, { timeout_ms = 30_000 } = {}) => {
  const started = performance.now()
  while (performance.now() - started < timeout_ms) {
    const { body: peers } = await client.request('GET', '/peers')
    if (peers.some((peer) => peer.peer_id === peer_id)) return
    await delay(250)
  }
  throw new Error(`peer ${peer_id} did not connect within ${timeout_ms} ms`)
}

// Starts node A, then node B bootstrapped from A's address, and waits until
// each lists the other in GET /peers. `first` and `second` take the options
// of start_loopback_node.
export const start_paired_nodes = async ({ first = {}, second = {} } = {}) => {
  const first_node = await start_loopback_node(first)
  const first_client = create_api_client({ base_url: first_node.base_url })
  const { peer_id: first_peer_id, address } = await dial_address_of(first_client)
  const second_node = await start_loopback_node({ ...second, network: { ...second.network, bootstrap: [address] } })
  const second_client = create_api_client({ base_url: second_node.base_url })
  const { body: second_settings } = await second_client.request('GET', '/settings')
  await wait_for_connected_peer(second_client, first_peer_id)
  await wait_for_connected_peer(first_client, second_settings.peer_id)
  return { first_node, first_client, first_peer_id, second_node, second_client, second_peer_id: second_settings.peer_id }
}
