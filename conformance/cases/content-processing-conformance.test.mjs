// Chapter 6 content processing, end to end through chapter 7: the F7 chirp
// and copies derived from it at test time are uploaded with POST
// /import/file, followed over the /api/ws import:* events, and checked
// through GET /tracks, GET /audio/{cid} and GET /images/{cid}. Every node
// runs with `network: false` and the pinned toolchain, except the
// `[node contract]` cases that put a recording fpcalc wrapper in front of the
// pinned fpcalc: §6.1.1 allows fpcalc or an equivalent library binding, so
// those cases check how a node that runs fpcalc through fpcalc_path calls it,
// not a spec clause. A missing toolchain fails these cases; none of them
// skips. Each case stops its nodes and closes its sockets when it finishes.
//
// Import failures assert an import:error event and no new track; the two
// failures chapter 7 names a code for (DEGENERATE_FINGERPRINT and
// TRACK_ID_COLLISION, §6.4.1) also assert that code. The served audio is
// inspected with the pinned ffmpeg.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, afterEach, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual, promisify } from 'node:util'

import { create_api_client } from '../harness/conformance-api-client.mjs'
import { F7_CHIRP_PATH, derive_audio_input, locate_ingest_toolchain } from '../harness/conformance-ingest-toolchain.mjs'
import { create_temporary_directory, start_node, stop_every_node, stop_running_nodes } from '../harness/conformance-node-process.mjs'

const run_file = promisify(execFile)

const open_sockets = new Set()
// Every case's nodes and sockets go when the case ends, pass or fail, so no
// more than the one or two nodes a case starts are ever live at once.
// Derived inputs are shared across cases, so temporary directories go only
// when the file ends.
const close_every_session = async () => {
  const sockets = [...open_sockets]
  open_sockets.clear()
  await Promise.all(sockets.map(async (socket) => await socket.close()))
  await stop_running_nodes()
}
afterEach(close_every_session)
after(async () => {
  await close_every_session()
  await stop_every_node()
})

const F7 = JSON.parse(await readFile(new URL('../../spec/fixtures/vectors/audio-pipeline-smoke.json', import.meta.url), 'utf8')).cases[0]
const F7_TRACK_ID = '13f92b74d4d33accd2424b87914fbc6d087b7557fb2166330756bdcddcd8b6db'
const F7_AUDIO_CID = F7.expected.audio_cid
const CHIRP_BYTES = await readFile(F7_CHIRP_PATH)
const CHIRP_DURATION_SECONDS = 10
const IMPORT_TIMEOUT_MS = 120_000
const INDEX_REBUILD_TIMEOUT_MS = 30_000

const sha256_hex = (data) => createHash('sha256').update(data).digest('hex')

// --- Toolchain and derived inputs -------------------------------------------

let located_toolchain
const toolchain = async () => {
  located_toolchain ??= locate_ingest_toolchain()
  return await located_toolchain
}

let input_directory
const derived_inputs = new Map()

// Derives one input from the chirp once per run; later calls reuse the file.
const derived_input = async (file_name, ffmpeg_arguments) => {
  if (!derived_inputs.has(file_name)) {
    derived_inputs.set(file_name, (async () => {
      const { ffmpeg_path } = await toolchain()
      input_directory ??= create_temporary_directory('content-inputs')
      return await derive_audio_input({ ffmpeg_path, output_path: join(await input_directory, file_name), ffmpeg_arguments })
    })())
  }
  return await derived_inputs.get(file_name)
}

const cover = async (color) => await derived_input(`cover-${color}.png`, [
  '-filter_complex', `color=c=${color}:s=64x64:d=1[cover]`, '-map', '[cover]', '-frames:v', '1'
])

// A FLAC copy of the chirp's audio packets (no re-encode) carrying the given
// tags and attached pictures. Not -bitexact, so the copy carries ffmpeg's
// encoder tag.
const tagged_copy = async ({ name, title, artist = 'Conformance Artist', album = 'Conformance Album', cover_colors = [] }) => {
  const cover_paths = await Promise.all(cover_colors.map(cover))
  return await derived_input(`${name}.flac`, [
    ...cover_paths.flatMap((path) => ['-i', path]),
    '-map', '0:a',
    ...cover_paths.flatMap((_path, index) => ['-map', `${index + 1}:v`]),
    '-c', 'copy',
    ...(cover_paths.length > 0 ? ['-disposition:v', 'attached_pic'] : []),
    '-metadata', `title=${title}`,
    '-metadata', `artist=${artist}`,
    '-metadata', `album=${album}`
  ])
}

const TAGGED_TITLE = 'Conformance First Title'
const RETAGGED_TITLE = 'Conformance Second Title'
const tagged_with_two_covers = async () => await tagged_copy({ name: 'tagged-two-covers', title: TAGGED_TITLE, cover_colors: ['red', 'blue'] })
const tagged_without_cover = async () => await tagged_copy({ name: 'tagged-no-cover', title: TAGGED_TITLE })
const retagged_with_cover = async () => await tagged_copy({ name: 'retagged-one-cover', title: RETAGGED_TITLE, artist: 'Other Artist', cover_colors: ['green'] })
const remuxed_mka = async () => await derived_input('remuxed.mka', ['-map', '0:a', '-c:a', 'copy', '-metadata', 'title=Conformance Remuxed'])

const silence = async (seconds) => await derived_input(`silence-${seconds}s.flac`, ['-af', `volume=0,atrim=duration=${seconds}`, '-c:a', 'flac'])
const silent_video = async () => await derived_input('silent-video.mp4', [
  '-filter_complex', 'color=c=black:s=64x64:d=2[picture]', '-map', '[picture]', '-c:v', 'mpeg4'
])

// The chirp looped to `seconds`: every length of 120 s or more shares the
// first 120 s, so they share a fingerprint and a track id (§6.4.1).
const looped_chirp = async (seconds) => await derived_input(`looped-${seconds}s.flac`, [
  '-af', `aloop=loop=-1:size=${44100 * CHIRP_DURATION_SECONDS},atrim=duration=${seconds}`, '-c:a', 'flac'
])

// The chirp reversed, as 16-bit PCM WAV: audio no other case imports.
const reversed_wav = async () => await derived_input('reversed.wav', ['-af', 'areverse', '-c:a', 'pcm_s16le', '-bitexact'])

const data_chunk_size_offset = (wav) => {
  let offset = 12
  while (offset + 8 <= wav.length) {
    const size = wav.readUInt32LE(offset + 4)
    if (wav.toString('latin1', offset, offset + 4) === 'data') return offset + 4
    offset += 8 + size + (size % 2)
  }
  throw new Error('the derived WAV has no data chunk')
}

// The reversed WAV with its data-chunk size field set to 0, all samples kept.
const wav_with_zeroed_data_size = async () => {
  const wav = Buffer.from(await readFile(await reversed_wav()))
  wav.writeUInt32LE(0, data_chunk_size_offset(wav))
  return { name: 'zeroed-data-size.wav', bytes: wav }
}

// The reversed WAV's header alone: a data chunk of size 0 and no samples.
const wav_without_samples = async () => {
  const wav = await readFile(await reversed_wav())
  const size_offset = data_chunk_size_offset(wav)
  const header = Buffer.from(wav.subarray(0, size_offset + 4))
  header.writeUInt32LE(0, size_offset)
  header.writeUInt32LE(header.length - 8, 4)
  return { name: 'zero-samples.wav', bytes: header }
}

const upload_of = async (input) => {
  if (typeof input !== 'string') return input
  return { name: input.split('/').at(-1), bytes: await readFile(input) }
}

// --- Inspecting audio with the pinned ffmpeg ---------------------------------

const write_temporary_file = async (name, bytes) => {
  const path = join(await create_temporary_directory('content-served'), name)
  await writeFile(path, bytes)
  return path
}

// ffmpeg -i with no output prints the stream list and exits 1.
const streams_of = async (path) => {
  const { ffmpeg_path } = await toolchain()
  const stderr = await run_file(ffmpeg_path, ['-hide_banner', '-nostdin', '-i', path])
    .then(({ stderr: text }) => text, (error) => error.stderr)
  return [...stderr.matchAll(/Stream #\d+:\d+[^:]*: (\w+):/g)].map((match) => match[1])
}

// The file's global tag keys. -bitexact keeps the dump from adding ffmpeg's
// own encoder key, and with it drops any encoder key the file carries.
const global_metadata_of = async (path) => {
  const { ffmpeg_path } = await toolchain()
  const { stdout } = await run_file(ffmpeg_path, ['-nostdin', '-loglevel', 'error', '-i', path, '-bitexact', '-f', 'ffmetadata', '-'])
  return stdout.split('\n').filter((line) => line !== '' && !line.startsWith(';')).map((line) => line.split('=')[0].toLowerCase())
}

// One hash per audio packet, copied without decoding.
const audio_packet_hashes_of = async (path) => {
  const { ffmpeg_path } = await toolchain()
  const { stdout } = await run_file(ffmpeg_path, ['-nostdin', '-loglevel', 'error', '-i', path, '-map', '0:a', '-c:a', 'copy', '-f', 'framemd5', '-'], { maxBuffer: 64 * 1024 * 1024 })
  return stdout.split('\n').filter((line) => line !== '' && !line.startsWith('#'))
}

const fpcalc_track_id_of = async (path) => {
  const { fpcalc_path } = await toolchain()
  const { stdout } = await run_file(fpcalc_path, ['-json', '-algorithm', '2', path])
  return sha256_hex(JSON.parse(stdout).fingerprint)
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff])

// --- Nodes and imports ----------------------------------------------------------

const start_ingest_node = async ({ fpcalc_path, config = {}, data_directory } = {}) => {
  const located = await toolchain()
  const node = await start_node({
    data_directory,
    config: { network: false, ffmpeg_path: located.ffmpeg_path, fpcalc_path: fpcalc_path ?? located.fpcalc_path, ...config }
  })
  const client = create_api_client({ base_url: node.base_url })
  const socket = await client.open_event_socket()
  open_sockets.add(socket)
  return { node, client, socket }
}

// Uploads the inputs as one POST /import/file and waits for its
// import:finished. Returns the ack and the batch's processed and error events.
const import_files = async ({ client, socket }, inputs) => {
  const form = new FormData()
  for (const input of inputs) {
    const { name, bytes } = await upload_of(input)
    form.append('files', new Blob([bytes]), name)
  }
  const ack = await client.request('POST', '/import/file', {}, { form })
  assert.equal(ack.status, 202, JSON.stringify(ack.body))
  const { import_id } = ack.body
  const of_batch = { matches: (payload) => payload.import_id === import_id }
  const finished = await socket.wait_for_event('import:finished', { ...of_batch, timeout_ms: IMPORT_TIMEOUT_MS })
  const batch_events = (type) => socket.events.filter((event) => event.type === type && event.payload.import_id === import_id).map((event) => event.payload)
  return { import_id, finished: finished.payload, processed: batch_events('import:processed-file'), errors: batch_events('import:error') }
}

const import_one = async (session, input) => {
  const outcome = await import_files(session, [input])
  assert.deepEqual(outcome.errors, [], `the import failed: ${JSON.stringify(outcome.errors)}`)
  assert.equal(outcome.processed.length, 1)
  return outcome.processed[0].track
}

const list_tracks = async ({ client }) => {
  const response = await client.request('GET', '/tracks', {}, { query: { limit: 100 } })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return response.body
}

const track_by_id = async (session, id) => (await list_tracks(session)).items.find((track) => track.id === id)

// Asserts an upload fails: one import:error (carrying expected_error_code
// when chapter 7 names one), no processed file, and the node's track list
// unchanged. The event's `error` is the chapter 7 Error envelope.
const assert_import_fails = async (session, input, expected_error_code) => {
  const before = await list_tracks(session)
  const { errors, processed, finished } = await import_files(session, [input])
  const name = typeof input === 'string' ? input : input.name
  assert.equal(errors.length, 1, `${name}: expected one import:error, got ${JSON.stringify(errors)}`)
  if (expected_error_code) assert.equal(errors[0].error?.error?.code, expected_error_code, `${name}: ${JSON.stringify(errors[0])}`)
  assert.deepEqual(processed, [], `${name}: imported as ${JSON.stringify(processed.map((event) => event.track?.id))}`)
  assert.equal(finished.track_count, 0)
  const after_import = await list_tracks(session)
  assert.equal(after_import.total, before.total, `${name}: the track count changed`)
  assert.deepEqual(after_import.items.map((track) => track.id).sort(), before.items.map((track) => track.id).sort())
}

const fetch_audio = async ({ client }, cid, headers = {}) =>
  await client.request('GET', '/audio/{cid}', { cid }, { headers, response_type: 'bytes' })

const served_audio_file = async (session, track) => {
  const response = await fetch_audio(session, track.audio_cid)
  assert.equal(response.status, 200)
  return { bytes: Buffer.from(response.body), path: await write_temporary_file('served-audio', response.body) }
}

// The identity's own library at `address`, as GET /identity/libraries lists it.
const own_library = async ({ client }, address) => {
  const response = await client.request('GET', '/identity/libraries')
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const library = response.body.find((item) => item.address === address)
  assert.ok(library !== undefined, `GET /identity/libraries lists no ${address}`)
  return library
}

const own_recordstore_address = async ({ client }) => {
  const response = await client.request('GET', '/identity')
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return response.body.own_library_address
}

const log_state = (library) => ({ length: library.length, heads: [...library.heads].sort() })

// Events that report an entry joining a library's log.
const APPEND_EVENT_TYPES = new Set(['track:added', 'library:replicated'])
const append_events_since = (socket, index) => socket.events.slice(index).filter((event) => APPEND_EVENT_TYPES.has(event.type))

const first_import_on_fresh_node = async (input, options) => {
  const session = await start_ingest_node(options)
  return { session, track: await import_one(session, input) }
}

// An fpcalc_path wrapper that records each call's arguments and a copy of
// its file operand, then runs the pinned fpcalc with the same arguments.
const recording_fpcalc = async () => {
  const { fpcalc_path } = await toolchain()
  const directory = await create_temporary_directory('fpcalc-calls')
  const calls_directory = join(directory, 'calls')
  await mkdir(calls_directory)
  const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`
  const script_path = join(directory, 'fpcalc-recording')
  await writeFile(script_path, [
    '#!/bin/sh',
    `call=$(mktemp ${quoted(join(calls_directory, 'call.XXXXXXXX'))}) || exit 70`,
    'printf \'%s\\n\' "$@" > "$call.arguments"',
    'for operand do :; done',
    'if [ -f "$operand" ]; then cp "$operand" "$call.input"; fi',
    `exec ${quoted(fpcalc_path)} "$@"`,
    ''
  ].join('\n'))
  await chmod(script_path, 0o755)
  const call_names = async () => (await readdir(calls_directory)).filter((name) => name.endsWith('.arguments')).map((name) => name.slice(0, -'.arguments'.length))
  // Calls since `earlier` (a list from call_names), each { arguments, input }.
  const calls_since = async (earlier = []) => {
    const seen = new Set(earlier)
    const names = (await call_names()).filter((name) => !seen.has(name))
    return await Promise.all(names.map(async (name) => ({
      arguments: (await readFile(join(calls_directory, `${name}.arguments`), 'utf8')).split('\n').slice(0, -1),
      input: await readFile(join(calls_directory, `${name}.input`)).catch(() => undefined)
    })))
  }
  return { path: script_path, call_names, calls_since }
}

// Imports `input` through a recording fpcalc and returns the fingerprinting
// calls the import made (those with a file operand), and the track.
const fingerprinting_calls_of_import = async (input) => {
  const recorder = await recording_fpcalc()
  const session = await start_ingest_node({ fpcalc_path: recorder.path })
  const earlier = await recorder.call_names()
  const track = await import_one(session, input)
  const calls = (await recorder.calls_since(earlier)).filter((call) => call.input !== undefined)
  assert.ok(calls.length > 0, 'the import ran no fpcalc call on a file through fpcalc_path (node contract: this node fingerprints with fpcalc)')
  return { calls, track }
}

// Output-format flags; every other fpcalc option changes the fingerprint.
const FPCALC_OUTPUT_FLAGS = new Set(['-json', '-text', '-plain'])

const options_of_call = (call) => call.arguments.slice(0, -1)

const algorithm_of_call = (call) => {
  const options = options_of_call(call)
  const index = options.indexOf('-algorithm')
  return index === -1 ? undefined : options[index + 1]
}

// --- Cases -----------------------------------------------------------------------

describe('§6.1 fingerprinting and track ids', () => {
  test('§6.1.1 [MUST] an imported F7 chirp gets the track id sha256 of the F7 fingerprint', async () => {
    const { track } = await first_import_on_fresh_node(F7_CHIRP_PATH)
    assert.equal(sha256_hex(F7.expected.fingerprint), F7_TRACK_ID)
    assert.equal(track.id, sha256_hex(F7.expected.fingerprint))
  })

  test('[node contract] when the node runs fpcalc through fpcalc_path, it passes -algorithm 2 (§6.1.2)', async () => {
    const { calls, track } = await fingerprinting_calls_of_import(F7_CHIRP_PATH)
    assert.ok(calls.some((call) => algorithm_of_call(call) === '2'), JSON.stringify(calls.map((call) => call.arguments)))
    assert.equal(track.id, F7_TRACK_ID)
  })

  test('[node contract] when the node runs fpcalc through fpcalc_path, it passes no fingerprint-affecting option beyond -json -algorithm 2 (§6.1.2)', async () => {
    const { calls } = await fingerprinting_calls_of_import(await tagged_without_cover())
    for (const call of calls) {
      const options = options_of_call(call)
      const algorithm_index = options.indexOf('-algorithm')
      const others = options.filter((_option, index) => index !== algorithm_index && index !== algorithm_index + 1)
      assert.deepEqual(others.filter((option) => !FPCALC_OUTPUT_FLAGS.has(option)), [], `fpcalc ${call.arguments.join(' ')}`)
    }
  })

  test('[node contract] when the node runs fpcalc through fpcalc_path, every call during an import names -algorithm 2 explicitly (§6.1.2)', async () => {
    const { calls } = await fingerprinting_calls_of_import(await retagged_with_cover())
    for (const call of calls) assert.equal(algorithm_of_call(call), '2', `fpcalc ${call.arguments.join(' ')}`)
  })

  test('§6.1.2.1 [MUST] tagged, retagged and remuxed .mka copies import to the F7 track id', async () => {
    const session = await start_ingest_node()
    for (const input of [await tagged_without_cover(), await retagged_with_cover(), await remuxed_mka()]) {
      const track = await import_one(session, input)
      assert.equal(track.id, F7_TRACK_ID, input)
    }
    const listed = await list_tracks(session)
    assert.deepEqual(listed.items.map((track) => track.id), [F7_TRACK_ID])
  })

  test('§6.1.2.1 [MUST] copies with different titles import to one track id', async () => {
    const session = await start_ingest_node()
    const first = await import_one(session, await tagged_without_cover())
    const second = await import_one(session, await tagged_copy({ name: 'retagged-no-cover', title: RETAGGED_TITLE, artist: 'Other Artist' }))
    assert.equal(first.id, second.id)
    assert.equal(first.id, F7_TRACK_ID)
    assert.equal((await list_tracks(session)).total, 1)
  })

  test('[node contract] when the node runs fpcalc through fpcalc_path, fpcalc receives the uploaded tagged bytes, not stripped audio (§6.1.2.1)', async () => {
    const uploaded = await tagged_with_two_covers()
    const uploaded_sha256 = sha256_hex(await readFile(uploaded))
    assert.notEqual(uploaded_sha256, F7.expected.stripped_audio_sha256)
    const { calls } = await fingerprinting_calls_of_import(uploaded)
    for (const call of calls) assert.equal(sha256_hex(call.input), uploaded_sha256, `fpcalc ${call.arguments.join(' ')} read other bytes`)
  })

  test('§6.1.3 [MUST] the track id is sha256 of fpcalc\'s printed fingerprint for the uploaded file', async () => {
    const uploaded = await tagged_with_two_covers()
    const { track } = await first_import_on_fresh_node(uploaded)
    assert.equal(track.id, await fpcalc_track_id_of(uploaded))
  })

  test('§6.1.5 [MUST] fpcalc on the served audio yields the imported track id', async () => {
    const { session, track } = await first_import_on_fresh_node(await retagged_with_cover())
    const { path } = await served_audio_file(session, track)
    assert.equal(await fpcalc_track_id_of(path), track.id)
  })
})

describe('§6.2 and §6.3 tag stripping, metadata and artwork', () => {
  test('§6.2.1 [MUST] a tagged copy\'s audio_cid is the F7 audio CID and its size the chirp\'s', async () => {
    const { track } = await first_import_on_fresh_node(await tagged_with_two_covers())
    assert.equal(track.audio_cid, F7_AUDIO_CID)
    assert.equal(track.audio_size_bytes, CHIRP_BYTES.length)
  })

  test('§6.2.1 [MUST] GET /audio/{cid} for tagged and retagged imports returns the chirp bytes exactly', async () => {
    for (const input of [await tagged_with_two_covers(), await retagged_with_cover()]) {
      const { session, track } = await first_import_on_fresh_node(input)
      const { bytes } = await served_audio_file(session, track)
      assert.equal(sha256_hex(bytes), sha256_hex(CHIRP_BYTES), input)
      assert.ok(bytes.equals(CHIRP_BYTES), input)
    }
  })

  test('§6.2.2 [MUST] served audio of a covered import holds one audio stream and no picture stream', async () => {
    const uploaded = await tagged_with_two_covers()
    assert.deepEqual(await streams_of(uploaded), ['Audio', 'Video', 'Video'], 'the derived input lacks its covers')
    const { session, track } = await first_import_on_fresh_node(uploaded)
    const { path } = await served_audio_file(session, track)
    assert.deepEqual(await streams_of(path), ['Audio'])
  })

  test('§6.2.2 [MUST] served audio packets equal the tagged source\'s audio packets', async () => {
    const uploaded = await tagged_with_two_covers()
    const { session, track } = await first_import_on_fresh_node(uploaded)
    const { path } = await served_audio_file(session, track)
    const source_packets = await audio_packet_hashes_of(uploaded)
    assert.ok(source_packets.length > 0)
    assert.deepEqual(await audio_packet_hashes_of(path), source_packets)
  })

  test('§6.2.2 [MUST] served audio carries no title, artist, album or picture metadata', async () => {
    const uploaded = await tagged_with_two_covers()
    const uploaded_bytes = await readFile(uploaded)
    assert.ok(uploaded_bytes.includes(TAGGED_TITLE) && uploaded_bytes.includes(PNG_SIGNATURE), 'the derived input lacks its tags or covers')
    const { session, track } = await first_import_on_fresh_node(uploaded)
    const { bytes, path } = await served_audio_file(session, track)
    const keys = await global_metadata_of(path)
    for (const key of ['title', 'artist', 'album']) assert.ok(!keys.includes(key), `served audio carries ${key}`)
    for (const text of [TAGGED_TITLE, 'Conformance Artist', 'Conformance Album']) assert.ok(!bytes.includes(text), `served audio holds "${text}"`)
    assert.ok(!bytes.includes(PNG_SIGNATURE), 'served audio holds a PNG picture')
  })

  test('§6.2.2 [MUST] served audio carries no Lavf or Lavc encoder tag', async () => {
    const uploaded = await tagged_with_two_covers()
    assert.ok((await readFile(uploaded)).includes('Lavf'), 'the derived input lacks an encoder tag')
    const { session, track } = await first_import_on_fresh_node(uploaded)
    const { bytes } = await served_audio_file(session, track)
    assert.ok(!bytes.includes('Lavf') && !bytes.includes('Lavc'), 'served audio holds an encoder-version tag')
  })

  test('§6.3.2 [MUST] an untagged import lists title and bpm null and the decoded duration_seconds', async () => {
    const { track } = await first_import_on_fresh_node(F7_CHIRP_PATH)
    // Spec §6.3.2: unknown is omission or null, never 0 or an empty string.
    assert.ok(track.title === null || track.title === undefined, `title ${JSON.stringify(track.title)}`)
    assert.ok(track.bpm === null || track.bpm === undefined, `bpm ${JSON.stringify(track.bpm)}`)
    assert.equal(track.duration_seconds, CHIRP_DURATION_SECONDS)
  })

  test('§6.3.3 [MUST] a copy with two covers lists two distinct artwork CIDs, each served by GET /images/{cid}', async () => {
    const { session, track } = await first_import_on_fresh_node(await tagged_with_two_covers())
    assert.ok(Array.isArray(track.artwork))
    assert.equal(track.artwork.length, 2, JSON.stringify(track.artwork))
    assert.notEqual(track.artwork[0], track.artwork[1])
    const cover_bytes = await Promise.all(['red', 'blue'].map(async (color) => await readFile(await cover(color))))
    for (const cid of track.artwork) {
      assert.match(cid, /^z[1-9A-HJ-NP-Za-km-z]+$/, 'an artwork element is not a base58btc CID (spec §2.4.1)')
      const response = await session.client.request('GET', '/images/{cid}', { cid }, { response_type: 'bytes' })
      assert.equal(response.status, 200, cid)
      assert.match(response.headers.get('content-type') ?? '', /^image\//)
      assert.ok(cover_bytes.some((bytes) => bytes.equals(Buffer.from(response.body))), `GET /images/${cid} serves neither cover`)
    }
  })

  test('§6.3.3 [MUST] an import with no cover lists an empty artwork array', async () => {
    const { track } = await first_import_on_fresh_node(await tagged_without_cover())
    assert.deepEqual(track.artwork, [])
    assert.equal(track.id, F7_TRACK_ID)
  })

  test('§6.3.4 [MUST] served audio of a covered import holds no picture', async () => {
    const { session, track } = await first_import_on_fresh_node(await retagged_with_cover())
    const { bytes, path } = await served_audio_file(session, track)
    assert.ok(!bytes.includes(PNG_SIGNATURE) && !bytes.includes(JPEG_SIGNATURE), 'served audio holds an image')
    assert.ok(!(await streams_of(path)).includes('Video'))
  })
})

describe('§6.4 track add pipeline', () => {
  test('§6.4.1 [MUST] importing the F7 chirp yields its track id and audio CID, and a second import adds no track', async () => {
    const session = await start_ingest_node()
    const track = await import_one(session, F7_CHIRP_PATH)
    assert.equal(track.id, F7_TRACK_ID)
    assert.equal(track.audio_cid, F7_AUDIO_CID)
    assert.equal(track.audio_size_bytes, CHIRP_BYTES.length)
    const again = await import_one(session, F7_CHIRP_PATH)
    assert.equal(again.id, F7_TRACK_ID)
    const listed = await list_tracks(session)
    assert.equal(listed.total, 1)
    assert.equal(listed.items[0].audio_cid, F7_AUDIO_CID)
  })

  test('§6.4.1 [MUST] text, a silent video, 0.1 s of silence and a missing file each end in import:error with no new track', async () => {
    const session = await start_ingest_node()
    await import_one(session, F7_CHIRP_PATH)
    await assert_import_fails(session, { name: 'not-audio.txt', bytes: Buffer.from('This is a text file, not audio.\n') })
    await assert_import_fails(session, await silent_video())
    await assert_import_fails(session, await silence(0.1))
    // Over HTTP a missing file arrives as an upload part with no bytes.
    await assert_import_fails(session, { name: 'missing.flac', bytes: Buffer.alloc(0) })
  })

  test('§6.4.1 [MUST] a WAV with a zeroed data-chunk size imports with the decoded duration_seconds', async () => {
    const { session, track } = await first_import_on_fresh_node(await wav_with_zeroed_data_size())
    assert.equal(track.duration_seconds, CHIRP_DURATION_SECONDS)
    assert.equal((await track_by_id(session, track.id)).duration_seconds, CHIRP_DURATION_SECONDS)
  })

  test('§6.4.1 [MUST] a zero-sample WAV ends in import:error with no new track', async () => {
    await assert_import_fails(await start_ingest_node(), await wav_without_samples())
  })

  test('§6.4.1 [MUST] ten seconds of silence ends in import:error with no new track', async () => {
    await assert_import_fails(await start_ingest_node(), await silence(10), 'DEGENERATE_FINGERPRINT')
  })

  test('§6.4.1 [MUST] a 170 s import sharing a track id with a 130 s track ends in import:error, and a 150 s one adds nothing', async () => {
    const session = await start_ingest_node()
    const original = await import_one(session, await looped_chirp(130))
    assert.equal(original.duration_seconds, 130)
    assert.equal(original.id, await fpcalc_track_id_of(await looped_chirp(170)), 'the derived inputs do not share a track id')
    await assert_import_fails(session, await looped_chirp(170), 'TRACK_ID_COLLISION')
    const within = await import_files(session, [await looped_chirp(150)])
    assert.deepEqual(within.errors, [])
    const listed = await list_tracks(session)
    assert.equal(listed.total, 1)
    assert.equal(listed.items[0].content_cid, original.content_cid)
    assert.equal(listed.items[0].duration_seconds, 130)
  })

  test('§6.4.3 [MUST] POST /tracks adopts the imported content_cid and refuses an audio or artwork CID', async () => {
    const { session, track } = await first_import_on_fresh_node(await tagged_with_two_covers())
    assert.equal(track.artwork.length, 2)
    const removed = await session.client.request('DELETE', '/tracks/{id}', { id: track.id })
    assert.equal(removed.status, 204, JSON.stringify(removed.body))
    assert.equal((await list_tracks(session)).total, 0)
    for (const cid of [track.audio_cid, track.artwork[0]]) {
      const refused = await session.client.request('POST', '/tracks', {}, { json: { content_cid: cid } })
      assert.ok(refused.status >= 400 && refused.status < 500, `POST /tracks with ${cid} answered ${refused.status}`)
      assert.equal((await list_tracks(session)).total, 0)
    }
    const adopted = await session.client.request('POST', '/tracks', {}, { json: { content_cid: track.content_cid } })
    assert.equal(adopted.status, 200, JSON.stringify(adopted.body))
    assert.equal(adopted.body.id, F7_TRACK_ID)
    assert.equal(adopted.body.content_cid, track.content_cid)
    const listed = await list_tracks(session)
    assert.deepEqual(listed.items.map((item) => [item.id, item.content_cid, item.audio_cid]), [[F7_TRACK_ID, track.content_cid, F7_AUDIO_CID]])
  })
})

describe('§2.10 deduplication', () => {
  test('§2.10 [MUST] the chirp and a tagged copy list as one track', async () => {
    const session = await start_ingest_node()
    await import_one(session, F7_CHIRP_PATH)
    await import_one(session, await tagged_without_cover())
    const listed = await list_tracks(session)
    assert.equal(listed.total, 1)
    assert.deepEqual(listed.items.map((track) => track.id), [F7_TRACK_ID])
  })

  test('§2.10 [MUST] copies with different titles and covers import to the F7 track id', async () => {
    const session = await start_ingest_node()
    for (const input of [await tagged_with_two_covers(), await retagged_with_cover()]) {
      assert.equal((await import_one(session, input)).id, F7_TRACK_ID, input)
    }
    assert.equal((await list_tracks(session)).total, 1)
  })

  test('§2.10 [MUST] two nodes importing the chirp and a covered copy hold the same audio_cid', async () => {
    const plain = await first_import_on_fresh_node(F7_CHIRP_PATH)
    const covered = await first_import_on_fresh_node(await tagged_with_two_covers())
    assert.equal(plain.track.audio_cid, covered.track.audio_cid)
    assert.equal(covered.track.audio_cid, F7_AUDIO_CID)
  })

  test('§2.10 [MUST] labelling a track leaves its content_cid unchanged', async () => {
    const { session, track } = await first_import_on_fresh_node(F7_CHIRP_PATH)
    const labelled = await session.client.request('PATCH', '/tracks/{id}/tags', { id: track.id }, { json: { add: ['conformance-label'] } })
    assert.equal(labelled.status, 200, JSON.stringify(labelled.body))
    const listed = await track_by_id(session, track.id)
    assert.ok(listed.tags.some((tag) => tag.tag === 'conformance-label'), JSON.stringify(listed.tags))
    assert.equal(listed.content_cid, track.content_cid)
    assert.equal((await list_tracks(session)).total, 1)
  })

  test('§2.10 [MUST] re-importing or re-adopting the same content appends nothing: the same track, content_cid, heads and length, and no track:added or library:replicated event', async () => {
    const session = await start_ingest_node()
    const address = await own_recordstore_address(session)
    const input = await tagged_with_two_covers()
    const first = await import_one(session, input)
    // The first import does fire track:added, so its absence below means something.
    await session.socket.wait_for_event('track:added', { matches: (payload) => payload?.track?.id === first.id, timeout_ms: INDEX_REBUILD_TIMEOUT_MS })
    const before = log_state(await own_library(session, address))
    const mark = session.socket.events.length

    const second = await import_one(session, input)
    assert.equal(second.id, first.id)
    assert.equal(second.content_cid, first.content_cid)
    assert.deepEqual(log_state(await own_library(session, address)), before, 'the re-import changed the library log')

    const adopted = await session.client.request('POST', '/tracks', {}, { json: { content_cid: first.content_cid } })
    assert.equal(adopted.status, 200, JSON.stringify(adopted.body))
    assert.equal(adopted.body.id, first.id)
    assert.equal(adopted.body.content_cid, first.content_cid)
    assert.deepEqual(log_state(await own_library(session, address)), before, 'the re-adopt changed the library log')

    const listed = await list_tracks(session)
    assert.equal(listed.total, 1)
    assert.equal(listed.items[0].content_cid, first.content_cid)
    assert.deepEqual(append_events_since(session.socket, mark), [])
  })

  test('§2.10 [MUST] adopting a track into a second own library appends one entry there and leaves the first library unchanged', async () => {
    const session = await start_ingest_node()
    const first_address = await own_recordstore_address(session)
    const track = await import_one(session, F7_CHIRP_PATH)
    const created = await session.client.request('POST', '/identity/libraries', {}, { json: { name: 'Conformance Second Library' } })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const second_address = created.body.address
    const first_before = log_state(await own_library(session, first_address))
    const second_before = log_state(await own_library(session, second_address))

    const adopted = await session.client.request('POST', '/tracks', {}, { json: { content_cid: track.content_cid, library_address: second_address } })
    assert.equal(adopted.status, 200, JSON.stringify(adopted.body))
    assert.equal(adopted.body.id, track.id)
    assert.equal(adopted.body.content_cid, track.content_cid)

    const second_after = await own_library(session, second_address)
    assert.equal(second_after.length, second_before.length + 1, 'the adopt did not append one entry to the second library')
    assert.notDeepEqual(log_state(second_after).heads, second_before.heads)
    assert.equal(second_after.track_count, 1)
    assert.deepEqual(log_state(await own_library(session, first_address)), first_before, 'the adopt changed the first library')
    const in_second = await session.client.request('GET', '/tracks', {}, { query: { library_addresses: second_address } })
    assert.equal(in_second.status, 200, JSON.stringify(in_second.body))
    assert.deepEqual(in_second.body.items.map((item) => [item.id, item.content_cid]), [[track.id, track.content_cid]])
  })
})

describe('§7 audio serving', () => {
  test('§7 GET /audio/{cid} [MUST] answers a byte range 206 with Content-Range, and an unsatisfiable one 416', async () => {
    const { session, track } = await first_import_on_fresh_node(F7_CHIRP_PATH)
    const size = CHIRP_BYTES.length
    const partial = await fetch_audio(session, track.audio_cid, { range: 'bytes=0-1023' })
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('content-range'), `bytes 0-1023/${size}`)
    assert.ok(Buffer.from(partial.body).equals(CHIRP_BYTES.subarray(0, 1024)))
    const tail = await fetch_audio(session, track.audio_cid, { range: `bytes=${size - 100}-` })
    assert.equal(tail.status, 206)
    assert.equal(tail.headers.get('content-range'), `bytes ${size - 100}-${size - 1}/${size}`)
    assert.ok(Buffer.from(tail.body).equals(CHIRP_BYTES.subarray(size - 100)))
    const unsatisfiable = await fetch_audio(session, track.audio_cid, { range: `bytes=${size}-` })
    assert.equal(unsatisfiable.status, 416)
    assert.equal(unsatisfiable.headers.get('content-range'), `bytes */${size}`)
  })
})

describe('§4.7 query database derivability', () => {
  test('§4.7 [MUST] a node restarted with an emptied index_dir lists the same tracks, labels, About and listens', async () => {
    const index_directory = await create_temporary_directory('content-index')
    const data_directory = await create_temporary_directory('content-data')
    const options = { data_directory, config: { index_dir: index_directory } }
    const first = await start_ingest_node(options)
    const track = await import_one(first, F7_CHIRP_PATH)
    await import_one(first, await looped_chirp(130))
    const library_address = track.library_addresses[0]
    const write = async (method, template, path_parameters, json) => {
      const response = await first.client.request(method, template, path_parameters, { json })
      assert.equal(response.status, 200, `${method} ${template}: ${JSON.stringify(response.body)}`)
    }
    await write('PATCH', '/tracks/{id}/tags', { id: track.id }, { add: ['conformance-derivable'] })
    await write('POST', '/libraries/{address}/about', { address: library_address }, { name: 'Conformance Derivable' })
    await write('POST', '/listens', {}, { track_id: track.id, library_address, listened_at_ms: Date.now() - 60_000 })

    const observe = async ({ client }) => {
      const tracks = (await client.request('GET', '/tracks', {}, { query: { limit: 100, sort: 'title', order: 'asc' } })).body
      const tags = (await client.request('GET', '/tags')).body
      const about = (await client.request('GET', '/libraries/{address}/about', { address: library_address })).body
      const listens = (await client.request('GET', '/listens')).body
      return {
        tracks: tracks.items.map(({ id, content_cid, audio_cid, audio_size_bytes, duration_seconds, artwork, tags: track_tags, listen_count }) =>
          ({ id, content_cid, audio_cid, audio_size_bytes, duration_seconds, artwork, track_tags, listen_count })).sort((a, b) => a.id.localeCompare(b.id)),
        total: tracks.total,
        tags,
        about,
        listens: listens.items.map(({ id, listen_count, listen_timestamps_ms }) => ({ id, listen_count, listen_timestamps_ms })),
        listen_total: listens.total
      }
    }
    const before = await observe(first)
    assert.equal(before.total, 2)
    assert.equal(before.listen_total, 1)
    assert.equal(before.about.name, 'Conformance Derivable')
    assert.ok(before.tracks.find((item) => item.id === track.id).track_tags.some((tag) => tag.tag === 'conformance-derivable'))

    await first.socket.close()
    open_sockets.delete(first.socket)
    assert.equal((await first.node.stop()).exit_code, 0, first.node.describe())
    const index_entries = await readdir(index_directory)
    assert.ok(index_entries.length > 0, 'the node wrote nothing under index_dir')
    for (const name of index_entries) await rm(join(index_directory, name), { recursive: true, force: true })
    assert.deepEqual(await readdir(index_directory), [])

    // The rebuild may run after readiness, so the lists get a liveness bound.
    const second = await start_ingest_node(options)
    let rebuilt = await observe(second)
    const started = performance.now()
    while (!isDeepStrictEqual(rebuilt, before) && performance.now() - started < INDEX_REBUILD_TIMEOUT_MS) {
      await delay(250)
      rebuilt = await observe(second)
    }
    assert.deepEqual(rebuilt, before)
  })
})
