import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { makeHome, runDsh } from '../../test/support/dsh-env.mjs'

const runtimeRequire = createRequire(new URL('../../runtime/package.json', import.meta.url))
const YAML = runtimeRequire('yaml')
const bundleUrl = new URL('./cordis.patch.yml', pathToFileURL(runtimeRequire.resolve('dsh-linux-bundle/package.json')))
class Js { constructor(src) { this.src = src } }
const yamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', identify: (value) => value instanceof Js, resolve: (src) => new Js(src) }] }
const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']

test('the composed profile preserves provider policies and mounts network recovery', async () => {
  const h = makeHome({
    bundles: BUNDLES,
    files: {
      '.config/dsh-linux/settings.json': JSON.stringify({
        providers: ['openrouter', 'anthropic', 'ollama'],
        ollamaModel: 'qwen3:8b',
      }),
    },
  })
  try {
    const result = await runDsh(h, ['--dump-config'])
    assert.equal(result.code, 0, result.stderr.slice(-1000))
    const rows = YAML.parse(result.stdout, yamlOptions)
    const byId = (id) => rows.find((row) => row.id === id)
    const evaluate = (value) => value instanceof Js
      ? new Function('baseUrl', `return (${value.src})`)(bundleUrl)
      : value
    const previousEnv = process.env
    let providers, deepseekRetry
    try {
      process.env = h.env()
      providers = evaluate(byId('llm-pi-ai').config.providers)
      deepseekRetry = evaluate(byId('llm-deepseek').config?.retryPolicy)
    } finally {
      process.env = previousEnv
    }

    assert.deepEqual(Object.keys(providers).sort(), ['anthropic', 'ollama', 'openrouter'])
    assert.equal(providers.openrouter.retryPolicy, undefined)
    assert.equal(providers.anthropic.retryPolicy, undefined)
    assert.equal(providers.ollama.retryPolicy, undefined)
    assert.equal(deepseekRetry, undefined)
    assert.deepEqual(Object.keys(byId('llm-deepseek').config ?? {}), [])
    const extension = byId('dsh-linux-network-retry')
    assert.ok(extension, 'the network retry extension is not mounted')
    assert.equal(extension.name, 'dsh-linux-plugins/network-retry')
    assert.deepEqual(extension.config.excludedProviders, ['ollama'])
    assert.doesNotMatch(result.stderr, /patch: entry .* not found/)
  } finally {
    h.cleanup()
  }
})
