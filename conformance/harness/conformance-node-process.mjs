// Launches the Record node binary under test the way a client application
// does (spec section 8.4): `RECORD_NODE_BINARY --port <p> --data-dir <d>
// [--config <f>]`, readiness by polling GET /settings, and SIGTERM then
// SIGKILL to stop. The suite never imports node code; this process boundary
// is the whole interface.

import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const READINESS_POLL_INTERVAL_MS = 250
export const READINESS_TIMEOUT_MS = 30_000
export const SHUTDOWN_GRACE_MS = 10_000
export const EXIT_STATUS_DATA_DIRECTORY_LOCKED = 75
const OUTPUT_LIMIT_CHARACTERS = 64 * 1024

const running_nodes = new Set()
const temporary_directories = new Set()
const START_ATTEMPTS = 3

// A child the case never stopped (an uncaught throw, a killed runner) must
// not outlive the test process.
process.on('exit', () => {
  for (const node of running_nodes) {
    if (node.exit_status === undefined) node.child.kill('SIGKILL')
  }
})

export const node_binary_path = () => {
  const binary = process.env.RECORD_NODE_BINARY
  if (binary === undefined || binary === '') {
    throw new Error('RECORD_NODE_BINARY is not set: name the Record node executable under test (it must take --port <port> and --data-dir <path>, spec section 8.4.2)')
  }
  return binary
}

// The executable for the second node of a two-node case. Unset, it is the
// node under test, so both nodes run one implementation; set, a case can pair
// two implementations to show they replicate with each other.
export const peer_binary_path = () => {
  const binary = process.env.RECORD_NODE_PEER_BINARY
  return binary === undefined || binary === '' ? node_binary_path() : binary
}

// The port is free when picked, but anything on the host binding an
// ephemeral port (an outgoing connection, another process) can take it before
// the node binds, so start_node retries a start that fails with EADDRINUSE.
// `excluding` keeps a second pick from returning a port already handed out.
export const find_free_port = async (host = '127.0.0.1', { excluding = [] } = {}) => {
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const server = createServer()
      server.once('error', reject)
      server.listen(0, host, () => {
        const { port: picked } = server.address()
        server.close(() => { resolve(picked) })
      })
    })
    if (!excluding.includes(port)) return port
  }
}

// Every directory made here is removed by stop_every_node.
export const create_temporary_directory = async (purpose) => {
  const directory = await mkdtemp(join(tmpdir(), `record-conformance-${purpose}-`))
  temporary_directories.add(directory)
  return directory
}

export const write_config_file = async (config) => {
  const path = join(await create_temporary_directory('config'), 'config.json')
  await writeFile(path, JSON.stringify(config, null, 2))
  return path
}

// RECORD_CONFIG would hand the node a config the case did not choose.
const environment_without_record_config = () => {
  const { RECORD_CONFIG: _unused, ...environment } = process.env
  return environment
}

const capture_output = (stream) => {
  let text = ''
  stream.on('data', (chunk) => { text = (text + chunk.toString()).slice(-OUTPUT_LIMIT_CHARACTERS) })
  return () => text
}

const spawn_binary = (argument_list, binary = node_binary_path()) => {
  const child = spawn(binary, argument_list, { env: environment_without_record_config(), stdio: ['ignore', 'pipe', 'pipe'] })
  const stdout = capture_output(child.stdout)
  const stderr = capture_output(child.stderr)
  const exited = new Promise((resolve) => {
    child.once('exit', (exit_code, signal) => { resolve({ exit_code, signal }) })
    child.once('error', (error) => { resolve({ exit_code: null, signal: null, error }) })
  })
  return { child, stdout, stderr, exited }
}

// Runs a command that is meant to finish on its own (a token command, or a
// start expected to fail) and returns its exit status and output.
export const run_node_command = async (argument_list, { timeout_ms = READINESS_TIMEOUT_MS } = {}) => {
  const { child, stdout, stderr, exited } = spawn_binary(argument_list)
  const outcome = await Promise.race([exited, delay(timeout_ms).then(() => undefined)])
  if (outcome === undefined) {
    child.kill('SIGKILL')
    throw new Error(`${argument_list.join(' ')} did not exit within ${timeout_ms} ms\n${stderr()}`)
  }
  return { ...outcome, stdout: stdout(), stderr: stderr() }
}

const url_host = (host) => (host.includes(':') ? `[${host}]` : host)

// Spawns a node without waiting for it. `config` is an object written to a
// temporary file, a path, or undefined for no --config at all. `port` is the
// API port to reach the node on; pass_port false leaves it to the config.
export const launch_node = async ({
  config,
  data_directory,
  port,
  host = '127.0.0.1',
  pass_port = true,
  pass_data_directory = true,
  excluded_ports = [],
  binary = node_binary_path()
} = {}) => {
  const api_port = port ?? await find_free_port(host, { excluding: excluded_ports })
  const directory = data_directory ?? await create_temporary_directory('data')
  const config_path = typeof config === 'string' || config === undefined ? config : await write_config_file(config)
  const argument_list = [
    ...(pass_port ? ['--port', String(api_port)] : []),
    ...(pass_data_directory ? ['--data-dir', directory] : []),
    ...(config_path === undefined ? [] : ['--config', config_path])
  ]
  const { child, stdout, stderr, exited } = spawn_binary(argument_list, binary)
  const node = {
    child,
    port: api_port,
    host,
    data_directory: directory,
    config_path,
    base_url: `http://${url_host(host)}:${api_port}/api`,
    stdout,
    stderr,
    exited,
    binary,
    exit_status: undefined,
    describe: () => `${binary} ${argument_list.join(' ')}\n--- stdout ---\n${stdout()}\n--- stderr ---\n${stderr()}`
  }
  running_nodes.add(node)
  exited.then((status) => {
    node.exit_status = status
    running_nodes.delete(node)
  })
  node.wait_for_exit = async (timeout_ms = READINESS_TIMEOUT_MS) => {
    const outcome = await Promise.race([exited, delay(timeout_ms).then(() => undefined)])
    if (outcome === undefined) throw new Error(`node did not exit within ${timeout_ms} ms\n${node.describe()}`)
    return outcome
  }
  node.wait_until_ready = async () => await wait_until_ready(node)
  node.stop = async () => await stop_node(node)
  node.kill = async () => {
    if (node.exit_status === undefined) child.kill('SIGKILL')
    return await exited
  }
  return node
}

// Spec section 8.4.3: GET /settings every 250 ms until 200, for up to 30 s.
const wait_until_ready = async (node) => {
  const started = performance.now()
  while (performance.now() - started < READINESS_TIMEOUT_MS) {
    if (node.exit_status !== undefined) {
      throw new Error(`node exited (status ${node.exit_status.exit_code}, signal ${node.exit_status.signal}) before it was ready\n${node.describe()}`)
    }
    try {
      const response = await fetch(`${node.base_url}/settings`, { signal: AbortSignal.timeout(READINESS_POLL_INTERVAL_MS * 4) })
      await response.arrayBuffer()
      if (response.status === 200) return performance.now() - started
    } catch {
      // Not listening yet.
    }
    await delay(READINESS_POLL_INTERVAL_MS)
  }
  throw new Error(`node was not ready within ${READINESS_TIMEOUT_MS} ms\n${node.describe()}`)
}

// Spec section 8.4.5: SIGTERM, then SIGKILL after 10 s.
const stop_node = async (node) => {
  if (node.exit_status !== undefined) return { ...node.exit_status, forced: false, elapsed_ms: 0 }
  const started = performance.now()
  node.child.kill('SIGTERM')
  const outcome = await Promise.race([node.exited, delay(SHUTDOWN_GRACE_MS).then(() => undefined)])
  if (outcome !== undefined) return { ...outcome, forced: false, elapsed_ms: performance.now() - started }
  node.child.kill('SIGKILL')
  return { ...await node.exited, forced: true, elapsed_ms: performance.now() - started }
}

const lost_port_race = (node) => node.exit_status !== undefined && /EADDRINUSE|address already in use/i.test(node.stderr())

// Launches and waits for readiness. When the harness picked the port and the
// node exits before ready because the port was taken meanwhile, it retries on
// a fresh port, up to START_ATTEMPTS launches.
export const start_node = async (options = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    const node = await launch_node(options)
    try {
      node.ready_elapsed_ms = await node.wait_until_ready()
      return node
    } catch (error) {
      await node.kill()
      if (options.port === undefined && attempt < START_ATTEMPTS && lost_port_race(node)) continue
      throw error
    }
  }
}

export const stop_running_nodes = async () => {
  await Promise.all([...running_nodes].map(async (node) => await node.stop()))
}

// Every case file calls this in after(), so a failing case leaves no node and
// no temporary directory behind.
export const stop_every_node = async () => {
  await stop_running_nodes()
  const directories = [...temporary_directories]
  temporary_directories.clear()
  await Promise.all(directories.map(async (directory) => await rm(directory, { recursive: true, force: true })))
}
