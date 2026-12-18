import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace, readJsonl } from '../support/app-ui.mjs'

const isReview = (request) => JSON.stringify(request.messages?.[0] ?? {}).includes('REVIEW_POLICY')

test('app: a fresh session defaults to Auto and reviews its first tool before execution', { skip }, async () => {
  const llmLog = join(mkdtempSync(join(tmpdir(), 'dsh-default-auto-llm-')), 'llm.jsonl')
  let targetFile
  let fileExistedAtReview
  const llm = await startMockLlm({ log: llmLog, rules: [
    {
      when: (_text, request) => isReview(request),
      reply: () => {
        fileExistedAtReview = existsSync(targetFile)
        return { text: '{"risk":"low","decision":"allow"}' }
      },
    },
    { when: 'write the auto marker', reply: { tool: 'bash', args: { description: 'write the Auto marker', command: 'printf AUTO-WROTE > auto-marker.txt && cat auto-marker.txt' } } },
    { when: 'AUTO-WROTE', reply: { text: 'AUTO-E2E-DONE' } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url, { defaultAuto: true }), files: { 'proj/README.md': 'hello\n' } })
  targetFile = join(h.home, 'proj/auto-marker.txt')
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env, command: appCommand })
  try {
    const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.waitFor(`[...document.querySelectorAll('button')].some((button) => button.innerText.trim() === 'Auto review')`, { what: 'Auto review selected in the composer', timeoutMs: 15_000 })
    await page.typeInto('[contenteditable=true]', 'write the auto marker')
    assert.ok(await page.evaluate(clickExpr('Send message')))
    await page.waitFor('document.body.innerText.includes("AUTO-E2E-DONE")', { what: 'the Auto-reviewed final response' })
    assert.equal(readFileSync(targetFile, 'utf8'), 'AUTO-WROTE')
    assert.equal(fileExistedAtReview, false, 'Auto allowed the call before its body executed')
    const reviews = readJsonl(llmLog).filter(isReview)
    assert.equal(reviews.length, 1, 'the first tool call received exactly one model review')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})
