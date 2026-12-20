import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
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

function spawnSyncCalls(source) {
  const calls = []
  for (const match of source.matchAll(/\bspawnSync\s*\(/g)) {
    const start = match.index + match[0].length
    let depth = 1
    let brackets = 0
    let braces = 0
    let argument = 1
    let timeout
    let quote = null
    let i = start
    // Skip property-only template interpolation; reject more complex syntax
    // and bare '/' (regex or division) rather than misbalancing delimiters.
    for (; i < source.length && depth; i++) {
      const char = source[i]
      const next = source[i + 1]
      if (quote) {
        if (char === '\\') i++
        else if (char === quote) quote = null
        else if (quote === '`' && char === '$' && next === '{') {
          const interpolation = /^\$\{\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\}/.exec(source.slice(i))
          if (!interpolation) throw new Error('unsupported template-literal interpolation in spawnSync arguments')
          i += interpolation[0].length - 1
        }
      } else if (char === '/' && next === '/') {
        const end = source.indexOf('\n', i + 2)
        i = end === -1 ? source.length : end
      } else if (char === '/' && next === '*') {
        const end = source.indexOf('*/', i + 2)
        if (end === -1) throw new Error('unterminated comment in spawnSync arguments')
        i = end + 1
      } else if (char === '/') {
        throw new Error('unsupported regex literal or division in spawnSync arguments')
      } else if (char === "'" || char === '"' || char === '`') {
        quote = char
      } else {
        if (argument === 3 && depth === 1 && brackets === 0 &&
          ((char === '{' && braces === 0) || (char === ',' && braces === 1))) {
          timeout ??= /^(?:\{|,)\s*timeout\s*:\s*(\d[\d_]*)/.exec(source.slice(i))?.[1]
        }
        if (char === '(') depth++
        else if (char === ')') depth--
        else if (char === '[') brackets++
        else if (char === ']') brackets--
        else if (char === '{') braces++
        else if (char === '}') braces--
        else if (char === ',' && depth === 1 && brackets === 0 && braces === 0) argument++
      }
    }
    if (depth) throw new Error('unterminated spawnSync argument list')
    calls.push({ args: source.slice(start, i - 1), timeout })
  }
  return calls
}

function upgradeSpawnTimeouts(source) {
  return spawnSyncCalls(source)
    .filter((call) => call.args.includes('upgrade.mjs'))
    .map((call) => call.timeout)
}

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

test('upgrade spawn timeout extraction does not borrow a later call timeout', () => {
  const source = `
    spawnSync(process.execPath, [join(repo, 'pipeline/upgrade.mjs'), nested(')')], {
      env: { TEXT: '})' },
    })
    execFileSync('later', [], { timeout: 123_000 })
  `
  assert.deepEqual(upgradeSpawnTimeouts(source), [undefined])
})

test('upgrade spawn timeout extraction handles nested delimiters and strings', () => {
  const source = `
    spawnSync(process.execPath, [join(repo, 'pipeline/upgrade.mjs'), () => nested(')')], {
      env: { TEXT: '}' }, timeout: 60_000,
    })
  `
  assert.deepEqual(upgradeSpawnTimeouts(source), ['60_000'])
})

test('upgrade spawn timeout extraction handles split path segments', () => {
  const source = "spawnSync(process.execPath, [join(tree, 'pipeline', 'upgrade.mjs')], { timeout: 60_000 })"
  assert.deepEqual(upgradeSpawnTimeouts(source), ['60_000'])
})

test('upgrade spawn timeout extraction ignores timeout text in nested env strings', () => {
  const source = `
    spawnSync(process.execPath, ['pipeline/upgrade.mjs'], {
      env: { TEXT: 'timeout: 60_000' },
    })
  `
  assert.deepEqual(upgradeSpawnTimeouts(source), [undefined])
})

test('upgrade spawn scanner accepts property interpolation and rejects complex interpolation', () => {
  const simple = "spawnSync(process.execPath, ['pipeline/upgrade.mjs'], { env: { PATH: `${bin}:${process.env.PATH}` }, timeout: 60_000 })"
  assert.deepEqual(upgradeSpawnTimeouts(simple), ['60_000'])
  const complex = "spawnSync(process.execPath, ['pipeline/upgrade.mjs'], { env: { PATH: `${join(bin, 'x')}` }, timeout: 60_000 })"
  assert.throws(() => upgradeSpawnTimeouts(complex), /unsupported template-literal interpolation/)
})

test('upgrade spawn scanner rejects regex literals', () => {
  const source = "spawnSync(process.execPath, ['pipeline/upgrade.mjs'], { env: { TEXT: /)/ }, timeout: 60_000 })"
  assert.throws(() => upgradeSpawnTimeouts(source), /unsupported regex literal/)
})

test('each upgrade.mjs spawn has a literal timeout within the npm runner timeout', () => {
  const runnerMatch = /--test-timeout[=\s](\d+)/.exec(scripts['test:pipeline'])
  assert.ok(runnerMatch, 'test:pipeline must set --test-timeout')
  const runner = Number(runnerMatch[1])
  const testDir = join(repo, 'pipeline/test')
  // This guard's own spawn strings are focused fixtures, not executable call sites.
  const files = readdirSync(testDir).filter((file) => file.endsWith('.test.mjs') && file !== basename(import.meta.filename))
  const calls = files.flatMap((file) => {
    const source = readFileSync(join(testDir, file), 'utf8')
    return upgradeSpawnTimeouts(source).map((timeout) => ({ file, timeout }))
  })
  assert.ok(calls.length > 0, 'no upgrade.mjs spawns found')
  for (const file of ['pipeline.test.mjs', 'upgrade-retry.test.mjs']) {
    assert.ok(calls.some((call) => call.file === file), `${file}: upgrade.mjs spawns were not scanned`)
  }
  for (const { file, timeout } of calls) {
    assert.ok(timeout, `${file}: upgrade spawn without a literal timeout`)
    assert.ok(Number(timeout.replaceAll('_', '')) <= runner, `${file}: upgrade spawn timeout exceeds the npm runner timeout`)
  }
})
