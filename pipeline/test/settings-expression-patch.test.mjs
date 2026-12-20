import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import z from '../../runtime/node_modules/@deepseek-ai/schemastery/lib/index.mjs'
import { patchSettingsExpressions } from '../../scripts/patch-settings-expressions.mjs'

const repo = resolve(import.meta.dirname, '../..')
const PACKAGE = 'node_modules/@deepseek-ai/dsh-settings'
let importSeq = 0

// A replacement that silently no-ops would test the wrong file shape, so check the result.
function assertStripped(text, file) {
  for (const name of ['formHasSecret', 'assertEditableExpressions', 'interpolateForm']) {
    assert.ok(!text.includes(name), `${file} still contains ${name} before patching`)
  }
}

// The installed runtime may already carry the patch, so strip it first: the patch then
// runs against upstream-shaped source, and the tests prove it adds the secret guard.
async function patchedSettings(t) {
  const runtime = mkdtempSync(join(repo, 'runtime', '.settings-expression-'))
  t.after(() => { rmSync(runtime, { recursive: true, force: true }) })
  cpSync(join(repo, 'runtime', PACKAGE), join(runtime, PACKAGE), { recursive: true })
  const sourcePath = join(runtime, PACKAGE, 'src/index.ts')
  const source = readFileSync(sourcePath, 'utf8')
    .replace(/function formHasSecret[\s\S]*?(?=\/\*\* Apply one path op)/, '')
    .replace('      assertEditableExpressions(schema, raw)\n      assertEditableExpressions(schema, inherited)\n', '')
    .replace('projectForm(form, interpolateForm(entry.fiber.ctx, form, raw))', 'projectForm(form, raw)')
    .replace('projectForm(form, interpolateForm(entry.fiber.ctx, form, inherited))', 'projectForm(form, inherited)')
  assertStripped(source, 'src/index.ts')
  writeFileSync(sourcePath, source)
  const libPath = join(runtime, PACKAGE, 'lib/index.js')
  const lib = readFileSync(libPath, 'utf8')
    .replace(/function formHasSecret[\s\S]*?(?=\/\*\* Apply one path op)/, '')
    .replace('\t\t\tassertEditableExpressions(schema, raw);\n\t\t\tassertEditableExpressions(schema, inherited);\n', '')
    .replace('projectForm(form, interpolateForm(entry.fiber.ctx, form, raw))', 'projectForm(form, raw)')
    .replace('projectForm(form, interpolateForm(entry.fiber.ctx, form, inherited))', 'projectForm(form, inherited)')
  assertStripped(lib, 'lib/index.js')
  writeFileSync(libPath, lib)
  patchSettingsExpressions(runtime)
  const path = join(runtime, PACKAGE, 'lib/index.js')
  return import(`${pathToFileURL(path).href}?case=${++importSeq}`)
}

async function mutate(t, { schema, raw, scope, path, value }) {
  const { SettingsForms } = await patchedSettings(t)
  const entry = {
    options: { id: 'test', config: raw },
    fiber: { runtime: { Config: schema }, ctx: scope },
  }
  let written
  const forms = Object.create(SettingsForms.prototype)
  forms.ownerContext = {
    configEditor: {
      entries: () => [entry],
      edit: async (_entry, change) => { written = change(raw, raw) },
    },
  }
  forms.describe = () => [{ ns: 'test', revision: 0 }]
  await forms.mutate('test', [{ op: 'set', path, value }], 0)
  return written
}

test('settings edits interpolate provider dictionaries without retaining __jsExpr', async (t) => {
  const schema = z.object({
    providers: z.dict(z.object({ apiKeyEnv: z.string() })).volatile(),
  })
  const written = await mutate(t, {
    schema,
    raw: { providers: { __jsExpr: 'routes' } },
    scope: { routes: { openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' } } },
    path: ['providers', 'openrouter', 'models'],
    value: [{ id: 'deepseek/deepseek-v4.1-flash-1214' }],
  })
  assert.deepEqual(written, {
    providers: {
      openrouter: {
        apiKeyEnv: 'OPENROUTER_API_KEY',
        models: [{ id: 'deepseek/deepseek-v4.1-flash-1214' }],
      },
    },
  })
})

test('an expression at a nonvolatile ancestor rejects the edit', async (t) => {
  const schema = z.object({
    providers: z.dict(z.object({ apiKeyEnv: z.string() })).volatile(),
  })
  await assert.rejects(mutate(t, {
    schema,
    raw: { __jsExpr: 'wholeConfig' },
    scope: { wholeConfig: { providers: { openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' } } } },
    path: ['providers', 'openrouter', 'models'],
    value: [{ id: 'deepseek/deepseek-v4.1-flash-1214' }],
  }), /Cannot edit beneath a non-volatile !!js expression/)
})

test('settings edits preserve secret expressions instead of persisting literal keys', async (t) => {
  const schema = z.object({
    apiKey: z.string().role('secret').volatile(),
    maxUses: z.number().volatile(),
  })
  const expression = { __jsExpr: 'secretKey' }
  const written = await mutate(t, {
    schema,
    raw: { apiKey: expression, maxUses: 5 },
    scope: { secretKey: 'sk-must-not-be-written' },
    path: ['maxUses'],
    value: 7,
  })
  assert.deepEqual(written, { apiKey: expression, maxUses: 7 })
  assert.ok(!JSON.stringify(written).includes('sk-must-not-be-written'))
})

test('a parent expression with secret descendants rejects the edit', async (t) => {
  const schema = z.object({
    apiKey: z.string().role('secret').volatile(),
    maxUses: z.number().volatile(),
  }).volatile()
  await assert.rejects(mutate(t, {
    schema,
    raw: { __jsExpr: 'wholeConfig' },
    scope: { wholeConfig: { apiKey: 'sk-must-not-be-written', maxUses: 5 } },
    path: ['maxUses'],
    value: 7,
  }), /Cannot edit beneath a !!js expression with secret fields/)
})

test('a secret inside a union or tuple wrapper still rejects an edit beneath an expression', async (t) => {
  for (const wrapper of [
    z.union([z.object({ apiKey: z.string().role('secret') }), z.string()]),
    z.tuple([z.object({ apiKey: z.string().role('secret') })]),
  ]) {
    const schema = z.object({ auth: wrapper, maxUses: z.number() }).volatile()
    await assert.rejects(mutate(t, {
      schema,
      raw: { __jsExpr: 'wholeConfig' },
      scope: { wholeConfig: { auth: { apiKey: 'sk-must-not-be-written' }, maxUses: 5 } },
      path: ['maxUses'],
      value: 7,
    }), /Cannot edit beneath a !!js expression with secret fields/)
  }
})
