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

test('CI runs exactly the scripts npm test is made of, each once', () => {
  const ci = job.steps.filter((s) => /^Test\b/.test(s.name ?? '')).flatMap((s) => runs(s.run))
  assert.deepEqual([...ci].sort(), runs(scripts.test).sort())
})

test('every Test step belongs to one matrix suite', () => {
  const suites = job.strategy.matrix.include.map((m) => m.suite)
  for (const step of job.steps.filter((s) => /^Test\b/.test(s.name ?? ''))) {
    const m = /^matrix\.suite == '([a-z]+)'$/.exec(step.if ?? '')
    assert.ok(m && suites.includes(m[1]), `${step.name} runs in no suite`)
  }
})
