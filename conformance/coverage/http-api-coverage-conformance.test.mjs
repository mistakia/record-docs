// Chapter 7 coverage: every path and method `spec/7-http-api.yaml` lists must
// have been sent by some case in this run, so an implementation cannot pass
// the suite while an endpoint goes unexercised. The API client appends each
// (method, template) it sends to RECORD_CONFORMANCE_COVERAGE_FILE as one JSON
// line; the package `test` script runs this file after every file in cases/.
// Templates the spec does not list (`/network-census`) are ignored.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HTTP_API_SPEC = fileURLToPath(new URL('../../spec/7-http-api.yaml', import.meta.url))
const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace'])

// The (METHOD, path) pairs under the top-level `paths:` key. Path keys sit at
// two-space indent and start with `/`; method keys sit at four-space indent
// under them. The file's layout is regular enough that no YAML parser is needed.
export const spec_operations = (yaml_text) => {
  const operations = []
  let in_paths = false
  let current_path
  for (const line of yaml_text.split('\n')) {
    if (/^\S/.test(line)) {
      in_paths = line.startsWith('paths:')
      current_path = undefined
      continue
    }
    if (!in_paths) continue
    const path_match = /^ {2}(\/\S*):\s*$/.exec(line)
    if (path_match !== null) {
      current_path = path_match[1]
      continue
    }
    const method_match = /^ {4}([a-z]+):\s*$/.exec(line)
    if (method_match !== null && current_path !== undefined && HTTP_METHODS.has(method_match[1])) {
      operations.push({ method: method_match[1].toUpperCase(), path: current_path })
    }
  }
  return operations
}

const operations_sent = (coverage_file) => {
  const sent = new Set()
  for (const line of readFileSync(coverage_file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    const { method, template } = JSON.parse(line)
    sent.add(`${String(method).toUpperCase()} ${template}`)
  }
  return sent
}

test('§7 [MUST] every path and method in 7-http-api.yaml was sent by some conformance case', () => {
  const coverage_file = process.env.RECORD_CONFORMANCE_COVERAGE_FILE
  assert.ok(
    coverage_file !== undefined && coverage_file !== '' && existsSync(coverage_file),
    'RECORD_CONFORMANCE_COVERAGE_FILE must name the file the case run appended to; run the suite with the package test script'
  )
  const operations = spec_operations(readFileSync(HTTP_API_SPEC, 'utf8'))
  assert.ok(operations.length > 0, `no operations parsed from ${HTTP_API_SPEC}`)
  const sent = operations_sent(coverage_file)
  const unsent = operations.map(({ method, path }) => `${method} ${path}`).filter((operation) => !sent.has(operation))
  assert.deepEqual(unsent, [], `chapter 7 operations no case sent (${unsent.length} of ${operations.length}):\n  ${unsent.join('\n  ')}`)
})
