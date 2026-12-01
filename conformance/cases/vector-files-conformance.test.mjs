// The language-neutral vector files under spec/fixtures/vectors/: each has
// the shape spec/fixtures/README.md documents, and every fixture id in the
// README's fixture index is carried by some file's fixture_id. No node runs
// here; the files are what another implementation's unit tests read.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const FIXTURES_DIRECTORY = fileURLToPath(new URL('../../spec/fixtures/', import.meta.url))
const CONFORMANCE_DIRECTORY = fileURLToPath(new URL('../', import.meta.url))
const VECTORS_DIRECTORY = join(FIXTURES_DIRECTORY, 'vectors')
const FIXTURE_ID = /\bF\d+\b/g

const vector_files = readdirSync(VECTORS_DIRECTORY)
  .filter((file_name) => file_name.endsWith('.json'))
  .sort()
  .map((file_name) => ({ file_name, body: JSON.parse(readFileSync(join(VECTORS_DIRECTORY, file_name), 'utf8')) }))

// The ids in the first column of the README's "## Fixture index" table.
const readme_fixture_ids = () => {
  const readme = readFileSync(join(FIXTURES_DIRECTORY, 'README.md'), 'utf8')
  const section = readme.split(/^## /m).find((part) => part.startsWith('Fixture index'))
  assert.ok(section !== undefined, 'spec/fixtures/README.md has no "## Fixture index" section')
  const ids = []
  for (const line of section.split('\n')) {
    const match = /^\|\s*(F\d+)\s*\|/.exec(line)
    if (match !== null) ids.push(match[1])
  }
  return ids
}

const is_object = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

describe('spec/fixtures/vectors language-neutral vector files', () => {
  test('the vectors directory holds vector files', () => {
    assert.ok(vector_files.length > 0, `no .json file under ${VECTORS_DIRECTORY}`)
  })

  for (const { file_name, body } of vector_files) {
    test(`${file_name} has the documented shape and its generator exists`, () => {
      assert.ok(is_object(body), 'the file is not a JSON object')
      assert.deepEqual(
        Object.keys(body).sort(),
        ['base-secret-scan', 'cases', 'description', 'fixture_id', 'generator'],
        'top-level members differ from {base-secret-scan, fixture_id, generator, description, cases}'
      )
      assert.equal(typeof body['base-secret-scan'], 'string')
      assert.equal(typeof body.fixture_id, 'string')
      assert.ok((body.fixture_id.match(FIXTURE_ID) ?? []).length > 0, `fixture_id ${JSON.stringify(body.fixture_id)} names no F<n> id`)
      assert.equal(typeof body.description, 'string')
      assert.ok(body.description.length > 0, 'description is empty')
      assert.equal(typeof body.generator, 'string')
      assert.ok(existsSync(join(FIXTURES_DIRECTORY, body.generator)), `generator ${body.generator} does not exist`)
      assert.equal(body.generator.replace(/^gen-/, '').replace(/\.mjs$/, '.json'), file_name, 'file name does not follow from the generator name')
      assert.ok(Array.isArray(body.cases) && body.cases.length > 0, 'cases is not a non-empty array')
      const names = new Set()
      body.cases.forEach((vector_case, index) => {
        assert.ok(is_object(vector_case), `cases[${index}] is not an object`)
        assert.deepEqual(Object.keys(vector_case).sort(), ['expected', 'inputs', 'name'], `cases[${index}] members differ from {name, inputs, expected}`)
        assert.equal(typeof vector_case.name, 'string', `cases[${index}].name is not a string`)
        assert.ok(!names.has(vector_case.name), `case name ${vector_case.name} repeats`)
        names.add(vector_case.name)
        assert.ok(vector_case.inputs !== undefined && vector_case.inputs !== null, `cases[${index}].inputs is missing`)
        assert.ok(vector_case.expected !== undefined && vector_case.expected !== null, `cases[${index}].expected is missing`)
      })
    })
  }

  test('every fixture id in the spec/fixtures/README.md fixture index appears in some vector file fixture_id', () => {
    const indexed = readme_fixture_ids()
    assert.ok(indexed.length > 0, 'the fixture index lists no ids')
    const carried = new Set(vector_files.flatMap(({ body }) => String(body.fixture_id ?? '').match(FIXTURE_ID) ?? []))
    const missing = indexed.filter((fixture_id) => !carried.has(fixture_id))
    assert.deepEqual(missing, [], `fixture ids with no vector file: ${missing.join(', ')}`)
  })
})

// conformance-case-map.md accounts for every record-node conformance case. Each
// row's destination must exist: a runner row names a test title in its case
// file, a vector row names a case in its vector file. The Counts line and the
// Totals table must agree with the rows.
const DISPOSITIONS = ['runner', 'vector', 'dropped']
const CASE_ROW = /^\| (\d+) \| (.*) \| (\w+) \| (.*) \|$/

const read_case_map = () => {
  const text = readFileSync(join(CONFORMANCE_DIRECTORY, 'conformance-case-map.md'), 'utf8')
  const [body, totals_section] = text.split(/^## Totals$/m)
  const rows = []
  let source_file
  for (const line of body.split('\n')) {
    const heading = /^## (\S+\.test\.ts)$/.exec(line)
    if (heading !== null) { source_file = heading[1]; continue }
    if (!/^\| \d/.test(line)) continue
    const match = CASE_ROW.exec(line)
    assert.ok(match !== null, `case map row does not parse: ${line}`)
    rows.push({ source_file, line: match[1], disposition: match[3], destination: match[4] })
  }
  const counts = /^Counts: (\d+) runner, (\d+) vector, (\d+) dropped\./m.exec(text)
  assert.ok(counts !== null, 'the case map has no Counts line')
  const totals = new Map()
  for (const line of (totals_section ?? '').split('\n')) {
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim().replace(/\*\*/g, ''))
    if (cells.length === 5 && /^\d+$/.test(cells[4])) totals.set(cells[0], cells.slice(1).map(Number))
  }
  return { rows, counts: counts.slice(1).map(Number), totals }
}

const tally = (rows) => DISPOSITIONS.map((disposition) => rows.filter((row) => row.disposition === disposition).length)

describe('conformance/conformance-case-map.md', () => {
  const { rows, counts, totals } = read_case_map()

  test('every row has a known disposition and the counts agree with the rows', () => {
    const unknown = rows.filter((row) => !DISPOSITIONS.includes(row.disposition))
    assert.deepEqual(unknown.map((row) => `${row.source_file}:${row.line} ${row.disposition}`), [], 'rows with an unknown disposition')
    assert.equal(rows.length, 244, 'the map does not account for 244 cases')
    assert.deepEqual(counts, tally(rows), 'the Counts line differs from the rows')
  })

  test('the Totals table agrees with the rows', () => {
    const files = [...new Set(rows.map((row) => row.source_file))]
    const all_row = [...totals.keys()].find((name) => name.startsWith('all '))
    assert.ok(all_row !== undefined, 'the Totals table has no all-files row')
    assert.deepEqual(totals.get(all_row), [...tally(rows), rows.length], 'the Totals all-files row differs from the rows')
    for (const file of files) {
      const per_file = rows.filter((row) => row.source_file === file)
      assert.deepEqual(totals.get(file), [...tally(per_file), per_file.length], `the Totals row for ${file} differs from its rows`)
    }
    assert.equal(totals.size, files.length + 1, 'the Totals table lists a file the map has no section for')
  })

  test('every runner row names a test title in its case file', () => {
    const sources = new Map()
    const missing = []
    for (const row of rows.filter(({ disposition }) => disposition === 'runner')) {
      const match = /^`([^`]+\.test\.mjs)`: (.+)$/.exec(row.destination)
      if (match === null) { missing.push(`${row.source_file}:${row.line} destination does not parse`); continue }
      const [, case_file, rest] = match
      const title = rest.split(' — ')[0]
      if (!sources.has(case_file)) {
        const path = join(CONFORMANCE_DIRECTORY, 'cases', case_file)
        sources.set(case_file, existsSync(path) ? readFileSync(path, 'utf8').replace(/\\'/g, "'") : null)
      }
      const source = sources.get(case_file)
      if (source === null) missing.push(`${row.source_file}:${row.line} names missing file ${case_file}`)
      else if (!source.includes(title)) missing.push(`${row.source_file}:${row.line} title not in ${case_file}: ${title}`)
    }
    assert.deepEqual(missing, [], 'runner rows whose test does not exist')
  })

  test('every vector row names a case in its vector file', () => {
    const names_by_file = new Map(vector_files.map(({ file_name, body }) => [file_name, new Set(body.cases.map(({ name }) => name))]))
    const missing = []
    for (const row of rows.filter(({ disposition }) => disposition === 'vector')) {
      const match = /^`([^`]+\.json)`: `([^`]+)`/.exec(row.destination)
      if (match === null) { missing.push(`${row.source_file}:${row.line} destination does not parse`); continue }
      const [, file_name, case_name] = match
      const names = names_by_file.get(file_name)
      if (names === undefined) missing.push(`${row.source_file}:${row.line} names missing file ${file_name}`)
      else if (!names.has(case_name)) missing.push(`${row.source_file}:${row.line} case not in ${file_name}: ${case_name}`)
    }
    assert.deepEqual(missing, [], 'vector rows whose case does not exist')
  })
})
