// Regenerate the README screenshots: the app from this checkout under Xvfb, a
// throwaway home, a private keyring and a scripted model, so nothing from your
// own setup (keys, skills, paths) can appear in them.
//   node scripts/screenshots.mjs        -> docs/screenshots/*.png
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchApp } from '../test/support/cdp.mjs'
import { startMockLlm } from '../test/support/mock-llm.mjs'
import { approveImports, have, makeHome, mockProviderPatch } from '../test/support/dsh-env.mjs'
import { clickExpr, fakeZenity, openWorkspace, sendMessage } from '../test/support/app-ui.mjs'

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

const keyringTools = ['dbus-run-session', 'gnome-keyring-daemon', 'secret-tool', 'xvfb-run']
if (!keyringTools.every(have)) throw new Error(`screenshots need ${keyringTools.join(', ')}`)

// A private keyring, so the first-run page is the same on a desktop and in CI.
const keyringSeed = [
  'mkdir -p "$XDG_DATA_HOME/keyrings"',
  'printf "[keyring]\\ndisplay-name=Login\\nctime=0\\nmtime=0\\nlock-on-idle=false\\nlock-after=false\\n" > "$XDG_DATA_HOME/keyrings/login.keyring"',
  'echo login > "$XDG_DATA_HOME/keyrings/default"',
  'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null || { echo "gnome-keyring-daemon failed to start" >&2; exit 1; }',
  'printf probe | secret-tool store --label=dsh-screenshot-probe app dsh-linux-screenshot kind probe >/dev/null && [ "$(secret-tool lookup app dsh-linux-screenshot kind probe)" = probe ] || { echo "keyring probe failed" >&2; exit 1; }',
  'exec "$@"',
].join('; ')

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
  const runDir = join(h.home, 'run')
  mkdirSync(runDir, { mode: 0o700 })
  const env = {
    ...h.env(), PATH: fakeZenity(h), XDG_RUNTIME_DIR: runDir, MOCK_API_KEY: '',
    GIO_USE_VFS: 'local', GVFS_DISABLE_FUSE: '1', NO_AT_BRIDGE: '1',
  }
  for (const k of ['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY']) delete env[k]
  const app = await launchApp({
    env,
    wrap: ['dbus-run-session', '--', 'sh', '-c', keyringSeed, 'sh', 'xvfb-run', '-a', '-s', '-screen 0 1440x920x24'],
  })
  try {
    const setup = await app.attach((u) => u.endsWith('/ui/setup.html'))
    await setup.waitFor('document.body.innerText.includes("CLAUDE.md")', { what: 'the setup page' })
    await setup.waitFor('document.getElementById("store").textContent.includes("keyring")', { what: 'keyring detection' })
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
  const env = {
    ...h.env(), PATH: fakeZenity(h), FIXTURE_LOG: join(h.home, 'fixture.jsonl'),
    DSH_LINUX_CREDENTIALS_OVERRIDE: 'file', LANG: 'en_US.UTF-8', LANGUAGE: 'en_US',
  }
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

// 3. Model picker favorites: starred models from two providers, with Manage
//    favorites for the provider-grouped catalog and its star toggles.
{
  const llm = await startMockLlm({ rules: [
    { when: 'Plan the release', reply: { text: 'Release checklist: run tests, refresh screenshots, then tag the release.' } },
  ] })
  const patch = `
- id: dsh-linux-default-auto
  disabled: true
- id: agent-default-model
  config:
    provider: demo-openrouter
    model: deepseek-v4.1-flash
- id: llm-pi-ai
  config:
    providers:
      demo-openrouter:
        displayName: OpenRouter
        apiKeyEnv: MOCK_API_KEY
        api: openai-completions
        baseURL: ${llm.url}
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek V4.1 Flash
          - id: kimi-k2
            name: Kimi K2
          - id: qwen3-coder
            name: Qwen3 Coder
      demo-anthropic:
        displayName: Anthropic
        apiKeyEnv: MOCK_API_KEY
        api: openai-completions
        baseURL: ${llm.url}
        models:
          - id: claude-sonnet-4.5
            name: Claude Sonnet 4.5
          - id: claude-haiku-4.5
            name: Claude Haiku 4.5
`
  const h = makeHome({ bundles: BUNDLES, patch, files: { 'proj/README.md': 'hello\n' } })
  mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({
    setupDone: true,
    modelFavorites: {
      favorites: [
        { provider: 'demo-openrouter', model: 'deepseek-v4.1-flash' },
        { provider: 'demo-anthropic', model: 'claude-sonnet-4.5' },
      ],
    },
  }))
  const env = {
    ...h.env(), PATH: fakeZenity(h), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file',
    LANG: 'en_US.UTF-8', LANGUAGE: 'en_US',
  }
  delete env.DISPLAY
  const app = await launchApp({ env })
  try {
    const page = await app.attach((u) => u.startsWith('http://127.0.0.1'))
    await openWorkspace(page)
    await sendMessage(page, 'Plan the release')
    await page.waitFor('document.body.innerText.includes("Release checklist")', { what: 'the reply' })
    const trigger = `[...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') || '').includes('Select model'))`
    await page.evaluate(`(${trigger}).click()`)
    await page.waitFor('!!document.querySelector("[data-model-menu]")', { what: 'the model menu' })
    const favoritesRow = `[...document.querySelectorAll('[data-model-menu] [role=menuitem]')].find((row) => row.innerText.includes('Favorite models'))`
    await page.waitFor(`!!(${favoritesRow})`, { what: 'the Favorite models entry' })
    await page.evaluate(`(${favoritesRow}).click()`)
    await page.waitFor('document.querySelector("[data-model-menu]")?.getAttribute("aria-label") === "Favorite models"', { what: 'the Favorite models pane' })
    await page.waitFor('document.querySelectorAll("[data-model-menu] [role=menuitemradio]").length === 2', { what: 'the favorite models' })
    await shoot(page, 'model-favorites.png')
  } finally {
    await app.kill()
    await llm.close()
    h.cleanup()
  }
}
