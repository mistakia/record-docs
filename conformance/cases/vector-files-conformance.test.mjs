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
