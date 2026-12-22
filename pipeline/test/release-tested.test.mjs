import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { alreadyTested, readCheckRuns, SUITES } from '../../scripts/release-tested.mjs'

const repo = resolve(import.meta.dirname, '../..')
const YAML = createRequire(join(repo, 'runtime/package.json'))('yaml')
const workflow = (name) => YAML.parse(readFileSync(join(repo, `.github/workflows/${name}`), 'utf8'))

const run = (name, conclusion = 'success', slug = 'github-actions') => ({ name, conclusion, app: { slug } })
const passed = SUITES.map((name) => run(name))

test('the same code with every suite passed needs no second run', () => {
  assert.equal(alreadyTested({ mergedTree: 'a', testedTree: 'a', checkRuns: passed }), true)
  assert.equal(alreadyTested({ mergedTree: 'a', testedTree: 'a', checkRuns: [...passed, ...passed] }), true, 'a dispatched run beside the pull request run')
})

test('anything less runs the tests again', () => {
  const cases = {
    'main moved': { mergedTree: 'b', testedTree: 'a', checkRuns: passed },
    'no trees': { mergedTree: '', testedTree: '', checkRuns: passed },
    'no checks': { mergedTree: 'a', testedTree: 'a', checkRuns: [] },
    'a suite is missing': { mergedTree: 'a', testedTree: 'a', checkRuns: passed.slice(1) },
    'a suite is running': { mergedTree: 'a', testedTree: 'a', checkRuns: [...passed.slice(1), run(SUITES[0], null)] },
    'a suite passed once and failed once': { mergedTree: 'a', testedTree: 'a', checkRuns: [...passed, run(SUITES[0], 'failure')] },
    'another app reports the name': { mergedTree: 'a', testedTree: 'a', checkRuns: [...passed.slice(1), run(SUITES[0], 'success', 'other')] },
  }
  for (const [name, input] of Object.entries(cases)) assert.equal(alreadyTested(input), false, name)
})

test('earlier attempts of a rerun check are read, and a partial list is refused', () => {
  const calls = []
  const api = (reply) => (args) => { calls.push(args.join(' ')); return JSON.stringify(reply) }
  assert.deepEqual(readCheckRuns(api({ total_count: 1, check_runs: [run('x')] }), 'o/r', 'abc'), [run('x')])
  assert.match(calls[0], /repos\/o\/r\/commits\/abc\/check-runs\?.*filter=all/)
  assert.throws(() => readCheckRuns(api({ total_count: 101, check_runs: [run('x')] }), 'o/r', 'abc'), /1 of 101/)
})

test('the suites are exactly the jobs test.yml runs', () => {
  const names = workflow('test.yml').jobs.test.strategy.matrix.include.map(({ suite, shard }) => `test (${suite}${shard ? ` ${shard}` : ''})`)
  assert.deepEqual([...SUITES].sort(), names.sort())
})

test('the release build skips only the repeated test run', () => {
  const { build } = workflow('release.yml').jobs
  assert.equal(build.permissions.checks, 'read')
  const check = build.steps.find((step) => step.id === 'tested')
  assert.equal(check.if, "github.event_name == 'pull_request'", 'a pushed tag is always tested')
  const conditional = build.steps.filter((step) => step.if && step !== check)
  assert.deepEqual(conditional.map((step) => step.run.trim()), ['npm test'])
  assert.equal(conditional[0].if, "steps.tested.outputs.tested != 'true'")
})
