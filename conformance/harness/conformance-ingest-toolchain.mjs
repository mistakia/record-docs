// The pinned ingest toolchain (spec sections 6.1.5 and 6.2.4): ffmpeg 7.1.1
// and fpcalc 1.5.1, found on PATH and handed to the node as ffmpeg_path and
// fpcalc_path. A missing or unpinned tool is an error, never a skip, so a
// run without the toolchain cannot pass its ingest cases by leaving them out.

import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run_file = promisify(execFile)

export const PINNED_FFMPEG_VERSION = '7.1.1'
export const PINNED_FPCALC_VERSION = '1.5.1'

// The F7 chirp, the one committed audio input; every other input derives from it.
export const F7_CHIRP_PATH = fileURLToPath(new URL('../../spec/fixtures/audio/chirp-10s.flac', import.meta.url))

const find_on_path = async (name) => {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory === '') continue
    const candidate = join(directory, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // Not in this directory.
    }
  }
  return undefined
}

// A distribution suffix on the pinned version (7.1.1-1ubuntu1) still matches.
const matches_pin = (version, pin) => version === pin || version.startsWith(`${pin}-`)

const locate_pinned_tool = async ({ name, pin, version_pattern }) => {
  const path = await find_on_path(name)
  if (path === undefined) throw new Error(`${name} ${pin} is not on PATH; ingest cases need the pinned toolchain (record-node cli/fetch-toolchain.sh installs it)`)
  const { stdout } = await run_file(path, ['-version'])
  const first_line = stdout.split('\n')[0] ?? ''
  const version = version_pattern.exec(first_line)?.[1]
  if (version === undefined || !matches_pin(version, pin)) throw new Error(`${path} reports "${first_line}", not the pinned ${name} ${pin}`)
  return path
}

export const locate_ingest_toolchain = async () => ({
  ffmpeg_path: await locate_pinned_tool({ name: 'ffmpeg', pin: PINNED_FFMPEG_VERSION, version_pattern: /^ffmpeg version (\S+)/ }),
  fpcalc_path: await locate_pinned_tool({ name: 'fpcalc', pin: PINNED_FPCALC_VERSION, version_pattern: /^fpcalc version (\S+)/i })
})

// Writes one derived audio input at test time: ffmpeg reads the F7 chirp
// and applies `ffmpeg_arguments` (filters, codec, container, metadata) to
// produce `output_path`. Silence, sweeps, a remuxed .mka, tagged copies and
// broken files all come from this, so no binary fixture beyond the chirp is
// committed.
export const derive_audio_input = async ({ ffmpeg_path, output_path, ffmpeg_arguments }) => {
  await run_file(ffmpeg_path, ['-nostdin', '-loglevel', 'error', '-y', '-i', F7_CHIRP_PATH, ...ffmpeg_arguments, output_path])
  return output_path
}
