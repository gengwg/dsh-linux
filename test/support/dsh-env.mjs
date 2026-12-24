// Throwaway dsh homes for tests: a fresh $DSH_HOME with one profile whose
// bundle list and user patch the test chooses, plus helpers to run dsh in it.
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
// Intentional coupling: reuse settingsPath()'s source of truth so a path change
// in plugins/ cannot desync test homes; moving that module must update this import.
import settings from '../../plugins/src/settings.cjs'

const repo = resolve(import.meta.dirname, '../..')
// The runtime directory holds the pinned dsh plus this repo's bundle and
// plugins, exactly as the package ships them (see runtime/package.json).
export const runtimeDir = process.env.DSH_LINUX_RUNTIME ?? join(repo, 'runtime')
export const dshBin = join(runtimeDir, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
// The pinned Node, Engram and mcp-grafana the package ships (scripts/fetch-vendor.mjs).
// Overridable to test an installed package instead of the checkout.
export const vendorNode = process.env.DSH_LINUX_NODE ?? join(repo, 'vendor', arch, 'node/bin/node')
export const vendorEngram = process.env.DSH_LINUX_ENGRAM_BIN ?? join(repo, 'vendor', arch, 'engram/engram')
export const vendorGrafana = process.env.DSH_LINUX_MCP_GRAFANA_BIN ?? join(repo, 'vendor', arch, 'mcp-grafana/mcp-grafana')
// bin/pnpm and the bundled node, appended to PATH as the app does it.
export const vendorBin = process.env.DSH_LINUX_BIN ?? join(repo, 'vendor', arch, 'bin')

export const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-session-titles-bundle', '@deepseek-ai/dsh-experimental-session-search']
export const HEADLESS_E2E_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle', '@deepseek-ai/dsh-experimental-forge-bundle']
/** Read a JSONL log; a missing log is an error rather than an empty list. */
export function readJsonl(path) {
  if (!existsSync(path)) throw new Error(`expected JSONL log not found: ${path}`)
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
}
export const have = (b) => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', b]).status === 0
const canRun = have('xvfb-run') && (!!process.env.DSH_LINUX_APP || existsSync(join(repo, 'shell/node_modules/electron/dist/electron')))
export const skip = canRun ? false : 'needs xvfb-run and the Electron binary (npm run setup)'
// The app under test: the checkout by default, or an installed binary.
export const appCommand = process.env.DSH_LINUX_APP ? [process.env.DSH_LINUX_APP] : undefined

// Scratch lives under ~/.cache when possible: /tmp can be a small per-user tmpfs.
function scratchRoot() {
  const base = process.env.DSH_LINUX_SCRATCH ?? join(process.env.HOME ?? tmpdir(), '.cache/dsh-linux-test')
  mkdirSync(base, { recursive: true })
  return base
}

export function mockProviderPatch(baseURL, { defaultAuto = false } = {}) {
  // Most scripted scenarios pin Workspace Write; default-auto.test.mjs opts in.
  return `
- id: dsh-linux-default-auto
  disabled: ${!defaultAuto}
- id: agent-default-model
  config:
    provider: mock
    model: mock-model
- id: llm-pi-ai
  config:
    providers:
      mock:
        apiKeyEnv: MOCK_API_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: mock-model
`
}

// A patch row that marks dsh's one-time Preview Notice as seen, the row dsh
// itself writes on Continue. The notice can open seconds after launch, over
// whatever a test is clicking, so makeHome starts every app home with it.
// The version is read from the installed client, so an upgrade that renames it
// fails here instead of letting the notice back in.
export function previewNoticeSeenPatch() {
  const client = readFileSync(join(runtimeDir, 'node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js'), 'utf8')
  const version = /const WELCOME_NOTICE_VERSION\s*=\s*[`'"]([^`'"]+)[`'"]/.exec(client)?.[1]
  if (!version) throw new Error('WELCOME_NOTICE_VERSION not found in @deepseek-ai/dsh-client-ui-settings-models; update previewNoticeSeenPatch')
  return `- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: ${version}`
}

export function makeHome({ profile = 'linux', bundles, patch = '[]', files = {} } = {}) {
  const home = mkdtempSync(join(scratchRoot(), 'home-'))
  const dshHome = join(home, '.dsh')
  const configHome = join(home, '.config')
  const dir = join(dshHome, 'profiles', profile)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `dsh-profile-${profile}`, private: true, dependencies: {}, dsh: { profile: { bundles } },
  }, null, 2))
  // Resolve the path from the settings module the app reads; shell/src/main.js
  // checks readSettings(env).setupDone at startup.
  function markSetupDone(extra = {}) {
    const file = settings.settingsPath({ XDG_CONFIG_HOME: configHome, HOME: home })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ setupDone: true, ...extra }))
  }
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  writeFileSync(join(dir, 'cordis.patch.yml'), `${patch}\n`)
  // dsh applies $DSH_HOME/cordis.patch.yml after the profile's, so tests that
  // rewrite the profile patch keep it. Only the web app has the notice's row;
  // elsewhere the patch would log "entry not found".
  if (bundles?.includes('@deepseek-ai/dsh-web-app')) writeFileSync(join(dshHome, 'cordis.patch.yml'), `${previewNoticeSeenPatch()}\n`)
  for (const [rel, content] of Object.entries(files)) {
    const p = join(home, rel)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, content)
  }
  return {
    home, dshHome, profile, dir, markSetupDone,
    env: (extra = {}) => ({
      ...process.env,
      HOME: home,
      DSH_HOME: dshHome,
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: join(home, '.local/share'),
      // Explicit, so a test that overrides HOME cannot reach the user's running host.
      XDG_STATE_HOME: join(home, '.local/state'),
      MOCK_API_KEY: 'mock',
      ...extra,
      PATH: `${extra.PATH ?? process.env.PATH}:${vendorBin}:${dirname(vendorNode)}`,
    }),
    cleanup: () => {
      // A stray FUSE mount (GVFS) under the home would make rm fail; unmount it first.
      try { execFileSync('fusermount3', ['-u', '-z', join(home, 'run/gvfs')], { stdio: 'ignore' }) } catch {}
      rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    },
  }
}

/**
 * Claude Code plugins in a test home: "good" enabled, "off" disabled. Only good's
 * listed and skills/ skills may reach the model (PLUGIN-LISTED-CANARY,
 * PLUGIN-DEFAULT-CANARY); its unlisted skill, its canary-skill (which loses to
 * ~/.claude/skills/canary-skill when that exists) and off's skill may not.
 */
export function fakeClaudePlugins(home) {
  const skill = (dir, name, marker) => {
    mkdirSync(join(dir, name), { recursive: true })
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${marker} marker skill\n---\nbody\n`)
  }
  const good = join(home, '.claude/plugins/cache/m/good/1.0.0')
  const off = join(home, '.claude/plugins/cache/m/off/1.0.0')
  mkdirSync(join(good, '.claude-plugin'), { recursive: true })
  writeFileSync(join(good, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'good', skills: ['./listed-skill'] }))
  skill(good, 'listed-skill', 'PLUGIN-LISTED-CANARY')
  skill(good, 'unlisted-skill', 'PLUGIN-UNLISTED-CANARY')
  skill(join(good, 'skills'), 'default-skill', 'PLUGIN-DEFAULT-CANARY')
  skill(join(good, 'skills'), 'canary-skill', 'PLUGIN-SHADOWED-CANARY')
  skill(join(off, 'skills'), 'off-skill', 'PLUGIN-DISABLED-CANARY')
  const install = (installPath) => [{ scope: 'user', installPath, version: '1.0.0' }]
  writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'good@m': install(good), 'off@m': install(off) } }))
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'good@m': true, 'off@m': false } }))
}

/** A fake `ssh` on a PATH dir: logs its argv to <home>/ssh.jsonl and prints SSH-OUT-CANARY. Returns the dir. */
export function fakeSsh(home) {
  const dir = join(home, 'fake-ssh-bin')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'ssh'), `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(join(home, 'ssh.jsonl'))}, JSON.stringify(process.argv.slice(2)) + '\\n')\nconsole.log('SSH-OUT-CANARY up 3 days')\n`, { mode: 0o755 })
  return dir
}

/** The runtime copy's session-import event helpers, so tests do not hard-code the module path twice. */
export async function loadAgentSessionEvents() {
  return import(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/agent-session-import/events.js'))
}

/** Settings entries approving MCP imports exactly as discovered in this home; cwd defaults to the app's launch directory. */
export async function approveImports(h, names, cwd = h.home) {
  const { discoverMcpServers, fingerprint } = await import(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/context.js'))
  return discoverMcpServers(h.env(), cwd).filter((s) => names.includes(s.name)).map((s) => ({ name: s.name, ...(s.cwd === undefined ? {} : { cwd: s.cwd }), fingerprint: fingerprint(s) }))
}

/** Whether dsh has worked through the sessions queued for import; it clears the queue and records the result in one write. */
export function importQueueIsDone(settingsPath) {
  try {
    return JSON.parse(readFileSync(settingsPath, 'utf8')).sessionImportQueue.length === 0
  } catch { return false } // read in the middle of a write
}

// `wrap` runs dsh under another command, e.g. a private D-Bus session:
// wrap: ['dbus-run-session', '--', 'sh', '-c', 'setup; exec "$@"', 'sh'].
// `plugin: true` runs `dsh plugin --profile <p> <args>` (pnpm with dsh's compatibility preflight).
export function runDsh(h, args, { env = {}, cwd, timeoutMs = 120_000, input, wrap = [], plugin = false } = {}) {
  return new Promise((resolvePromise) => {
    const argv = [...wrap, vendorNode, dshBin, ...(plugin ? ['plugin'] : []), '--profile', h.profile, ...args]
    const child = spawn(argv[0], argv.slice(1), {
      env: h.env(env), cwd: cwd ?? h.home, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('close', (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }) })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}
