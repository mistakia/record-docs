// Spec section 8.7.3's token-management surface as the node contract fixes
// it: `token issue|list|revoke`, run with --data-dir and no --config, beside
// a running node whose remote listener requires a bearer token. The CLI's
// syntax, output shape and exit codes are record-node's contract, not the
// spec's, and those cases carry `[node contract]`. Every node here runs with
// `network: false`.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { create_api_client, event_socket_upgrade_status } from '../harness/conformance-api-client.mjs'
import {
  create_temporary_directory,
  find_free_port,
  launch_node,
  run_node_command,
  start_node,
  stop_every_node,
  write_config_file
} from '../harness/conformance-node-process.mjs'

after(stop_every_node)

// RFC 7230 token characters, 1 to 2048 of them (7-http-api.yaml, x-websocket-events).
const TOKEN_CHARSET = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,2048}$/
const UNUSED_LIBRARY_ADDRESS = '/record/zBwWX6eaeb5ZhToR5AL62215fMiLTZYAtYpnDcBCebF4PJiLWK2n8MnGCArMMZc3nbLvaCGsg51etXpMrdVH5rgd9DUf8/library'
const LIVENESS_BOUND_MS = 10_000

const token_command = async (data_directory, ...argument_list) =>
  await run_node_command(['token', ...argument_list, '--data-dir', data_directory])

const stdout_lines = (stdout) => stdout.split('\n').filter((line) => line !== '')

const issue_token = async (data_directory, label, ...flags) => {
  const result = await token_command(data_directory, 'issue', '--label', label, ...flags)
  assert.equal(result.exit_code, 0, result.stderr)
  return result.stdout.trim()
}

// `token list` lines: id, status, creation time, label, tab-separated.
const listed_tokens = async (data_directory) => {
  const result = await token_command(data_directory, 'list')
  assert.equal(result.exit_code, 0, result.stderr)
  return stdout_lines(result.stdout).map((line) => {
    const fields = line.split('\t')
    return { fields, id: fields[0], status: fields[1], created_at: fields[2], label: fields[3] }
  })
}

const listed_token = async (data_directory, label) => {
  const entry = (await listed_tokens(data_directory)).find((candidate) => candidate.label === label)
  assert.ok(entry !== undefined, `token list shows no token labelled ${label}`)
  return entry
}

const wait_for_status = async (request, expected_status) => {
  const started = performance.now()
  let status = (await request()).status
  while (status !== expected_status && performance.now() - started < LIVENESS_BOUND_MS) {
    await delay(100)
    status = (await request()).status
  }
  return status
}

describe('§8.7.3 token CLI beside a node with a remote listener', () => {
  let data_directory
  let node_url
  let config_with_node_url
  let remote
  let loopback

  before(async () => {
    data_directory = await create_temporary_directory('data')
    const remote_port = await find_free_port()
    node_url = `http://127.0.0.1:${remote_port}`
    config_with_node_url = await write_config_file({ network: false, remote_listener: { host: '127.0.0.1', port: remote_port }, node_url })
    const node = await start_node({ config: config_with_node_url, data_directory })
    remote = create_api_client({ base_url: `${node_url}/api` })
    loopback = create_api_client({ base_url: node.base_url })
  })

  test('[node contract] token issue --label prints only the token on stdout, one line in the §8.7.3 RFC 7230 token charset', async () => {
    const result = await token_command(data_directory, 'issue', '--label', 'issue-case')
    assert.equal(result.exit_code, 0, result.stderr)
    const lines = stdout_lines(result.stdout)
    assert.equal(lines.length, 1)
    assert.match(lines[0], TOKEN_CHARSET)
  })

  test('[node contract] token list shows id, status, creation time and label as four tab-separated fields and never the token (§8.7.3)', async () => {
    const token = await issue_token(data_directory, 'list-case')
    const result = await token_command(data_directory, 'list')
    assert.equal(result.exit_code, 0, result.stderr)
    assert.ok(!result.stdout.includes(token), 'token list printed the token')
    const entry = await listed_token(data_directory, 'list-case')
    assert.equal(entry.fields.length, 4)
    assert.match(entry.id, /^\S+$/)
    assert.equal(entry.status, 'active')
    assert.ok(!Number.isNaN(Date.parse(entry.created_at)), `creation time ${entry.created_at} is not a date`)
  })

  test('§8.7.3 [MUST] an issued token authenticates on the remote listener, and a missing or unknown token gets 401', async () => {
    const token = await issue_token(data_directory, 'remote-case')
    assert.equal((await remote.request('GET', '/settings', {}, { token })).status, 200)
    assert.equal((await remote.request('GET', '/settings')).status, 401)
    assert.equal((await remote.request('GET', '/settings', {}, { token: `${token}x` })).status, 401)
    assert.equal((await loopback.request('GET', '/settings')).status, 200)
  })

  test('§8.7.3 [MUST] the remote listener refuses a WebSocket upgrade without a valid token with 401', async () => {
    assert.equal(await event_socket_upgrade_status({ base_url: remote.base_url }), 401)
    assert.equal(await event_socket_upgrade_status({ base_url: remote.base_url, token: 'not-an-issued-token' }), 401)
    await assert.rejects(remote.open_event_socket())
  })

  test('§8.7.3 [MUST] token revoke refuses the token on the remote listener with 401 without a node restart', async () => {
    const token = await issue_token(data_directory, 'revoke-case')
    const authenticated = async () => await remote.request('GET', '/settings', {}, { token })
    assert.equal((await authenticated()).status, 200)
    const { id } = await listed_token(data_directory, 'revoke-case')
    const result = await token_command(data_directory, 'revoke', id)
    assert.equal(result.exit_code, 0, result.stderr)
    assert.equal(await wait_for_status(authenticated, 401), 401)
    assert.match((await listed_token(data_directory, 'revoke-case')).status, /^revoked /)
  })

  test('§8.7.3 [MUST] token revoke closes an open bearer.<token> WebSocket on the remote listener with 1008', async () => {
    const token = await issue_token(data_directory, 'websocket-case')
    const events = await remote.open_event_socket({ token })
    assert.equal(events.protocol, 'record')
    const { id } = await listed_token(data_directory, 'websocket-case')
    assert.equal((await token_command(data_directory, 'revoke', id)).exit_code, 0)
    const closed = await Promise.race([events.closed, delay(LIVENESS_BOUND_MS).then(() => undefined)])
    assert.ok(closed !== undefined, `the WebSocket stayed open ${LIVENESS_BOUND_MS} ms after revocation`)
    assert.equal(closed.code, 1008)
  })

  test('[node contract] token issue --manages prints only the token on stdout and the managed_label_libraries entry on stderr', async () => {
    const result = await token_command(data_directory, 'issue', '--label', 'manages-case', '--manages', UNUSED_LIBRARY_ADDRESS)
    assert.equal(result.exit_code, 0, result.stderr)
    const lines = stdout_lines(result.stdout)
    assert.equal(lines.length, 1)
    assert.match(lines[0], TOKEN_CHARSET)
    const { id } = await listed_token(data_directory, 'manages-case')
    const entries = result.stderr.split('\n').flatMap((line) => {
      const start = line.indexOf('"managed_label_libraries"')
      if (start === -1) return []
      try {
        return [JSON.parse(`{${line.slice(start)}}`).managed_label_libraries]
      } catch {
        return []
      }
    })
    assert.deepEqual(entries, [{ [UNUSED_LIBRARY_ADDRESS]: id }], result.stderr)
  })

  test('§8.7.3 [MUST] the node stores only a hash of a token: no file under the data directory holds the token', async () => {
    const token = await issue_token(data_directory, 'hash-only-case')
    const needles = [Buffer.from(token)]
    if (/^(?:[0-9a-f]{2})+$/i.test(token)) needles.push(Buffer.from(token, 'hex'))
    const entries = await readdir(data_directory, { recursive: true, withFileTypes: true })
    const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
    assert.ok(files.length > 0, 'the data directory holds no file')
    for (const file of files) {
      // A running node's transient files (a journal) may vanish mid-scan.
      const bytes = await readFile(file).catch((error) => { if (error.code === 'ENOENT') return Buffer.alloc(0); throw error })
      for (const needle of needles) assert.equal(bytes.indexOf(needle), -1, `${file} holds the token`)
    }
  })

  test('§8.7.9 [MAY] token issue --connect-uri prints one record://connect URI of the config node_url and a working token', async () => {
    const result = await run_node_command(['token', 'issue', '--label', 'connect-uri-case', '--connect-uri', '--config', config_with_node_url, '--data-dir', data_directory])
    assert.equal(result.exit_code, 0, result.stderr)
    const lines = stdout_lines(result.stdout)
    assert.equal(lines.length, 1)
    const uri = new URL(lines[0])
    assert.equal(uri.protocol, 'record:')
    assert.equal(uri.host, 'connect')
    assert.deepEqual([...uri.searchParams.keys()], ['node_url', 'node_token'])
    assert.equal(uri.searchParams.get('node_url'), node_url)
    const token = uri.searchParams.get('node_token')
    assert.match(token, TOKEN_CHARSET)
    assert.equal((await remote.request('GET', '/settings', {}, { token })).status, 200)
  })

  test('[node contract] token issue --connect-uri is refused with exit 1 when the config has no node_url', async () => {
    const result = await token_command(data_directory, 'issue', '--label', 'connect-uri-refused', '--connect-uri')
    assert.equal(result.exit_code, 1)
    assert.equal(result.stdout, '')
    assert.equal((await listed_tokens(data_directory)).some((entry) => entry.label === 'connect-uri-refused'), false)
  })

  const refused_commands = {
    'issue without --label': ['issue'],
    'issue with an empty label': ['issue', '--label', ''],
    'issue with an extra argument': ['issue', '--label', 'extra-argument', 'extra'],
    'issue with --manages naming no library address': ['issue', '--label', 'bad-manages', '--manages', 'not-a-library-address'],
    'revoke of an unknown id': ['revoke', 'ffffffffffff'],
    'revoke without an id': ['revoke'],
    'list with --label': ['list', '--label', 'misplaced'],
    'list with --manages': ['list', '--manages', UNUSED_LIBRARY_ADDRESS],
    'list with --connect-uri': ['list', '--connect-uri'],
    'an unknown token command': ['rotate']
  }
  for (const [name, argument_list] of Object.entries(refused_commands)) {
    test(`[node contract] token ${name} is refused with exit 1 and issues nothing`, async () => {
      const count_before = (await listed_tokens(data_directory)).length
      const result = await token_command(data_directory, ...argument_list)
      assert.equal(result.exit_code, 1, result.stderr)
      assert.equal(result.stdout, '')
      assert.equal((await listed_tokens(data_directory)).length, count_before)
    })
  }

  test('[node contract] --label, --manages and --connect-uri on a node start are refused with exit 1', async () => {
    for (const flags of [['--label', 'start'], ['--manages', UNUSED_LIBRARY_ADDRESS], ['--connect-uri']]) {
      const result = await run_node_command(['--port', String(await find_free_port()), '--data-dir', await create_temporary_directory('data'), ...flags])
      assert.equal(result.exit_code, 1, `${flags.join(' ')}: ${result.stderr}`)
    }
  })
})

// Every regular file under `directory` with a digest of its bytes, keyed by
// relative path. Lock files come and go with each command, so they are left out.
const file_digests = async (directory) => {
  const digests = new Map()
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const relative_path = relative(directory, path)
    if (relative_path.split(sep).some((part) => part.includes('.lock'))) continue
    digests.set(relative_path, createHash('sha256').update(await readFile(path)).digest('hex'))
  }
  return digests
}

// Requests until one answers `wanted` or the bound runs out; every status
// seen is returned, so a case can also assert one never appeared.
const statuses_until = async (request, wanted) => {
  const seen = []
  const started = performance.now()
  for (;;) {
    seen.push((await request()).status)
    if (seen.at(-1) === wanted || performance.now() - started >= LIVENESS_BOUND_MS) return seen
    await delay(100)
  }
}

describe('§8.7.3 a token store the node cannot read', () => {
  test('§8.7.3 [MUST] a node that cannot read its token store answers 503, never 401, on the remote listener with or without a token, and recovers without a restart', async () => {
    // The store is wherever `token issue` writes: the one file the command
    // adds or changes in a data directory no node has started in.
    const data_directory = await create_temporary_directory('data')
    const before_issue = await file_digests(data_directory)
    const token = await issue_token(data_directory, 'store-case')
    const after_issue = await file_digests(data_directory)
    const changed = [...after_issue.keys()].filter((path) => after_issue.get(path) !== before_issue.get(path))
    assert.equal(changed.length, 1, `token issue changed ${JSON.stringify(changed)}, not exactly one file`)
    const store_path = join(data_directory, changed[0])

    const remote_port = await find_free_port()
    const config = await write_config_file({ network: false, remote_listener: { host: '127.0.0.1', port: remote_port } })
    const node = await start_node({ config, data_directory })
    const remote = create_api_client({ base_url: `http://127.0.0.1:${remote_port}/api` })
    const with_token = async () => await remote.request('GET', '/settings', {}, { token })
    const without_token = async () => await remote.request('GET', '/settings')
    assert.equal((await with_token()).status, 200)

    // A directory where the store was: present, but not readable as a store.
    const store_bytes = await readFile(store_path)
    await rm(store_path)
    await mkdir(store_path)
    const seen = await statuses_until(with_token, 503)
    assert.ok(!seen.includes(401), `a token request got 401 while the store was unreadable: ${seen.join(', ')}`)
    assert.equal(seen.at(-1), 503, `a token request never got 503: ${seen.join(', ')}`)
    assert.equal((await with_token()).status, 503)
    assert.equal((await without_token()).status, 503)

    await rm(store_path, { recursive: true })
    await writeFile(store_path, store_bytes)
    const restored = await statuses_until(with_token, 200)
    assert.equal(restored.at(-1), 200, `the token did not authenticate again after the store came back: ${restored.join(', ')}`)
    assert.equal((await without_token()).status, 401)
    assert.equal((await node.stop()).exit_code, 0, node.describe())
  })
})

describe('§7 node-managed label libraries', () => {
  test('§7 [MUST] a label write to a node-managed label library needs that library\'s token, even on the tokenless loopback listener', async () => {
    const data_directory = await create_temporary_directory('data')
    const first_start = await start_node({ config: { network: false }, data_directory })
    const { body: identity } = await create_api_client({ base_url: first_start.base_url }).request('GET', '/identity')
    const library_address = identity.own_library_address
    assert.equal((await first_start.stop()).exit_code, 0)

    const managing_token = await issue_token(data_directory, 'label-writer', '--manages', library_address)
    const other_token = await issue_token(data_directory, 'other-client')
    const { id: managing_id } = await listed_token(data_directory, 'label-writer')
    const node = await launch_node({ config: { network: false, managed_label_libraries: { [library_address]: managing_id } }, data_directory })
    await node.wait_until_ready()
    const loopback = create_api_client({ base_url: node.base_url })
    const label_write = { track_id: 'ab'.repeat(32), tag: 'conformance/managed', library_address }

    const tokenless = await loopback.request('POST', '/tags', {}, { json: label_write })
    assert.equal(tokenless.status, 403)
    assert.equal(tokenless.body.error.code, 'FORBIDDEN')
    assert.equal((await loopback.request('POST', '/tags', {}, { json: label_write, token: other_token })).status, 403)
    assert.equal((await loopback.request('POST', '/tags', {}, { json: label_write, token: managing_token })).status, 200)
    // Writes to an unmanaged library keep the tokenless loopback caller's rights.
    assert.equal((await loopback.request('POST', '/tags', {}, { json: { track_id: 'cd'.repeat(32), tag: 'conformance/unmanaged' } })).status, 200)
    assert.equal((await node.stop()).exit_code, 0)
  })
})
