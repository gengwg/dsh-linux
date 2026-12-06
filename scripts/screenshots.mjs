// Regenerate the README screenshots: the app from this checkout under Xvfb, a
// throwaway home and a scripted model, so nothing from your own setup (keys,
// skills, paths) can appear in them.
//   node scripts/screenshots.mjs        -> docs/screenshots/*.png
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchApp } from '../test/support/cdp.mjs'
import { startMockLlm } from '../test/support/mock-llm.mjs'
import { makeHome, mockProviderPatch, approveImports } from '../test/support/dsh-env.mjs'
import { fakeZenity, clickExpr, openWorkspace } from '../test/support/app-ui.mjs'

const repo = resolve(import.meta.dirname, '..')
const out = join(repo, 'docs/screenshots')
const fixture = join(repo, 'test/support/mcp-fixture.mjs')
const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
mkdirSync(out, { recursive: true })

async function shoot(page, name) {
  await sleep(800) // let transitions settle
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(out, name), Buffer.from(data, 'base64'))
  console.log(`wrote docs/screenshots/${name}`)
}

const files = {
  'proj/.git/HEAD': 'ref: refs/heads/main\n',
  'proj/AGENTS.md': '# Project notes\n',
  '.claude/CLAUDE.md': '# My rules\n',
  '.claude/skills/changelog/SKILL.md': '---\nname: changelog\ndescription: Use when updating CHANGELOG.md\n---\n',
  '.claude.json': JSON.stringify({ mcpServers: { chat: { command: process.execPath, args: [fixture] } } }),
}

// 1. First run: what the setup window finds and asks for.
{
  const h = makeHome({ bundles: BUNDLES, files })
  const env = { ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  for (const k of ['DISPLAY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY']) delete env[k]
  const app = await launchApp({ env })
  try {
    const setup = await app.attach((u) => u.endsWith('/ui/setup.html'))
    await setup.waitFor('document.body.innerText.includes("CLAUDE.md")', { what: 'the setup page' })
    await setup.typeInto('#key', 'sk-or-v1-0000000000000000000000000000')
    await shoot(setup, 'first-run.png')
  } finally {
    await app.kill()
    h.cleanup()
  }
}

// 2. Build mode: a command ran in the sandbox without asking; a connector
//    message waits for approval with its payload shown.
{
  const llm = await startMockLlm({ rules: [
    { when: 'add a hello script', reply: { tool: 'bash', args: { description: 'Create hello.sh', command: 'printf "#!/bin/sh\\necho hello\\n" > hello.sh && chmod +x hello.sh && ./hello.sh' } } },
    { when: 'hello', reply: { tool: 'mcp__chat__send_message', args: { to: '#team', text: 'Added hello.sh; run ./hello.sh to try it.' } } },
  ] })
  const h = makeHome({ bundles: BUNDLES, patch: mockProviderPatch(llm.url), files })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, mcpImports: await approveImports(h, ['chat']) }))
  const env = { ...h.env(), PATH: fakeZenity(h), FIXTURE_LOG: join(h.home, 'fixture.jsonl'), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  const app = await launchApp({ env })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await page.typeInto('[contenteditable=true]', 'Please add a hello script and tell the team')
    await page.evaluate(clickExpr('Send message'))
    await page.waitFor('document.body.innerText.includes("Allow once")', { what: 'the approval card' })
    await shoot(page, 'build-mode.png')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
}
