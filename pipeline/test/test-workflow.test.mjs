import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const repo = resolve(import.meta.dirname, '../..')
const YAML = createRequire(join(repo, 'runtime/package.json'))('yaml')
const job = YAML.parse(readFileSync(join(repo, '.github/workflows/test.yml'), 'utf8')).jobs.test
const scripts = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts
const runs = (text) => [...text.matchAll(/npm run (\S+)/g)].map((m) => m[1])
const testSteps = job.steps.filter((s) => /^Test\b/.test(s.name ?? ''))
const runsIn = (step, combination) => String(step.if ?? '').split('&&').every((part) => {
  const m = /^\s*matrix\.(suite|shard) == '([^']+)'\s*$/.exec(part)
  if (!m) throw new Error(`unsupported if clause: ${part}`)
  return combination[m[1]] === m[2]
})

test('CI runs unit and pipeline once and e2e once in each desktop shard', () => {
  const ci = job.strategy.matrix.include.flatMap((combination) =>
    testSteps.filter((s) => runsIn(s, combination)).flatMap((s) => runs(s.run)))
  const expected = runs(scripts.test).flatMap((script) => script === 'test:e2e'
    ? job.strategy.matrix.include.filter((combination) => combination.suite === 'desktop').map(() => script)
    : [script])
  assert.deepEqual([...ci].sort(), expected.sort())
})

test('every Test step belongs to one matrix suite', () => {
  for (const step of testSteps) {
    assert.ok(job.strategy.matrix.include.some((combination) => runsIn(step, combination)), `${step.name} runs in no suite`)
  }
})

test('every desktop leg passes its matrix shard to the e2e runner', () => {
  for (const combination of job.strategy.matrix.include.filter((m) => m.suite === 'desktop')) {
    const step = testSteps.find((s) => runsIn(s, combination) && runs(s.run).includes('test:e2e'))
    assert.equal(step?.env?.E2E_SHARD, '${{ matrix.shard }}')
  }
  assert.match(scripts['test:e2e'], /\$\{E2E_SHARD:\+--test-shard=\$E2E_SHARD\}/)
})

test('workflow conditions reject unsupported clauses', () => {
  assert.throws(() => runsIn({ if: "matrix.shards == 'desktop'" }, { suite: 'desktop' }), /unsupported if clause/)
})

test('each upgrade.mjs spawn has a literal timeout within the npm runner timeout', () => {
  const source = readFileSync(join(repo, 'pipeline/test/pipeline.test.mjs'), 'utf8')
  const runnerMatch = /--test-timeout=(\d+)/.exec(scripts['test:pipeline'])
  assert.ok(runnerMatch, 'test:pipeline must set --test-timeout')
  const runner = Number(runnerMatch[1])
  const upgradeCalls = source.split('spawnSync(').slice(1).filter((call) => call.includes('pipeline/upgrade.mjs'))
  assert.ok(upgradeCalls.length > 0, 'no upgrade.mjs spawns found')
  for (const call of upgradeCalls) {
    const end = call.indexOf('})')
    const match = /timeout: (\d[\d_]*)/.exec(end === -1 ? call : call.slice(0, end + 2))
    assert.ok(match, 'upgrade spawn without a literal timeout')
    assert.ok(Number(match[1].replaceAll('_', '')) <= runner)
  }
})
