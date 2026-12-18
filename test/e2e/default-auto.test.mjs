import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from '../support/cdp.mjs'
import { startMockLlm } from '../support/mock-llm.mjs'
import { BUNDLES, skip, appCommand, makeHome, mockProviderPatch } from '../support/dsh-env.mjs'
import { fakeZenity, openWorkspace, readJsonl, sendMessage } from '../support/app-ui.mjs'

const isReview = (request) => JSON.stringify(request.messages?.[0] ?? {}).includes('REVIEW_POLICY')

test('app: fresh sessions use Auto and seeded forks preserve Workspace Write', { skip }, async () => {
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
    { when: 'confirm the workspace policy', reply: { text: 'WORKSPACE-READY' } },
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
    await sendMessage(page, 'write the auto marker')
    await page.waitFor('document.body.innerText.includes("AUTO-E2E-DONE")', { what: 'the Auto-reviewed final response' })
    assert.equal(readFileSync(targetFile, 'utf8'), 'AUTO-WROTE')
    assert.equal(fileExistedAtReview, false, 'Auto allowed the call before its body executed')
    const reviews = readJsonl(llmLog).filter(isReview)
    assert.equal(reviews.length, 1, 'the first tool call received exactly one model review')

    await sendMessage(page, '/permission workspace-write')
    await page.waitFor(`[...document.querySelectorAll('button')].some((button) => button.innerText.trim() === 'Workspace Write')`, { what: 'Workspace Write selected in the source session' })
    await sendMessage(page, 'confirm the workspace policy')
    await page.waitFor('document.body.innerText.includes("WORKSPACE-READY")', { what: 'a completed turn after the permission switch' })
    await page.waitFor(`[...document.querySelectorAll('[data-turn-tail] button[aria-label="Branch into a new conversation"]')].filter((button) => button.getAttribute('aria-disabled') !== 'true').length >= 2`, { what: 'the post-switch turn branch action' })
    assert.ok(await page.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('[data-turn-tail] button[aria-label="Branch into a new conversation"]')].filter((button) => button.getAttribute('aria-disabled') !== 'true')
      const button = buttons.at(-1)
      if (!button) return false
      button.click()
      return true
    })()`))
    try {
      await page.waitFor(`document.querySelector('[role="separator"][aria-label="Inherited history above"]') && [...document.querySelectorAll('button')].some((button) => button.innerText.trim() === 'Workspace Write')`, { what: 'the fork to retain Workspace Write', timeoutMs: 15_000 })
    } catch (error) {
      error.message += `\nvisible: ${(await page.evaluate('document.body.innerText')).slice(-4000)}`
      throw error
    }
    assert.equal(readJsonl(llmLog).filter(isReview).length, 1, 'forking itself adds no model review')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
    rmSync(join(llmLog, '..'), { recursive: true, force: true })
  }
})
