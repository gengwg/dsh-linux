import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applySetup, setupState } from '../src/setup.js'

const runtimeDir = resolve(import.meta.dirname, '../../runtime')
const ID = '11111111-1111-4111-8111-111111111111'
function home(t) {
  const value = mkdtempSync(join(tmpdir(), 'setup-session-import-'))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}
function claude(home, id, prompt = 'import this', cwd = home) {
  const dir = join(home, '.claude/projects/project')
  mkdirSync(dir, { recursive: true })
  const rows = [
    { type: 'user', uuid: `u-${id}`, timestamp: '2026-01-01T00:00:00.000Z', cwd, message: { role: 'user', content: prompt } },
    { type: 'assistant', uuid: `a-${id}`, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } },
  ]
  writeFileSync(join(dir, `${id}.jsonl`), `${rows.map(JSON.stringify).join('\n')}\n`)
}
function fakeOpenCode(home, text = 'database failed') {
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'opencode'), `#!/bin/sh\nprintf '%s\\n' '${text}' >&2\nexit 1\n`, { mode: 0o755 })
  return bin
}
function codex(home, id, prompt = 'codex import', cwd = home) {
  const dir = join(home, '.codex/sessions/2026/01/01')
  mkdirSync(dir, { recursive: true })
  const rows = [
    { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id, cwd, originator: 'codex_cli_rs', source: 'cli' } },
    { timestamp: '2026-01-01T00:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: prompt } },
    { timestamp: '2026-01-01T00:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] } },
  ]
  writeFileSync(join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`), `${rows.map(JSON.stringify).join('\n')}\n`)
}
function settings(home) {
  return JSON.parse(readFileSync(join(home, '.config/dsh-linux/settings.json'), 'utf8'))
}

test('an empty session selection does not run source discovery', async () => {
  const { resolveSelections } = await import(join(runtimeDir, 'node_modules/dsh-linux-plugins/src/agent-session-import/sources.js'))
  let called = false
  const result = await resolveSelections({ selections: [], exec: () => { called = true } })
  assert.deepEqual(result, [])
  assert.equal(called, false)
})

test('setup state offers ten selected sessions per source without transcript bodies', async (t) => {
  const h = home(t)
  for (let i = 0; i < 12; i++) claude(h, `${String(i + 1).padStart(8, '0')}-1111-4111-8111-111111111111`, `question ${i}`)
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  const state = await setupState({ runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh') })
  assert.equal(state.sessionSources.length, 1)
  assert.equal(state.sessionSources[0].source, 'claude-code')
  assert.equal(state.sessionSources[0].sessions.length, 12)
  assert.equal(state.sessionSources[0].sessions.filter((session) => session.selected).length, 10)
  assert.equal(state.sessionSources[0].sessions[0].cwd, h)
  assert.ok(!JSON.stringify(state.sessionSources).includes('"turns"'))
  assert.ok(!JSON.stringify(state.sessionSources).includes('imported answer'))
  assert.equal(state.sessionErrors[0].source, 'opencode')
})

test('setup discovers and approves project MCP servers from known workspaces', async (t) => {
  const h = home(t)
  const project = join(h, 'project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: 'node', args: ['tool.js'] } } }))
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  const projectDirs = async () => [project]
  const state = await setupState({ runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs })
  assert.deepEqual(state.mcpServers.map((server) => server.name), ['projtool'])
  assert.equal(state.mcpServers[0].cwd, project)
  await applySetup({ kind: 'skip', mcpImports: [{ name: 'projtool', cwd: project }] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs })
  assert.equal(settings(h).mcpImports.length, 1)
  assert.equal(settings(h).mcpImports[0].name, 'projtool')
  assert.equal(settings(h).mcpImports[0].cwd, project)
  assert.match(settings(h).mcpImports[0].fingerprint, /^[0-9a-f]{16}$/)
  rmSync(join(project, '.mcp.json'))
  await applySetup({ kind: 'skip', mcpImports: [] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs: async () => [] })
  assert.equal(settings(h).mcpImports.length, 0, 'removing a project .mcp.json drops its approval')
})

test('setup state offers OpenAI Codex sessions with their original cwd', async (t) => {
  const h = home(t)
  const project = join(h, 'codex-project')
  mkdirSync(project, { recursive: true })
  codex(h, ID, 'codex prompt', project)
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  const state = await setupState({ runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh') })
  const source = state.sessionSources.find((group) => group.source === 'codex')
  assert.equal(source.label, 'OpenAI Codex')
  assert.deepEqual(source.sessions.map(({ id, title, cwd, selected }) => ({ id, title, cwd, selected })), [{ id: ID, title: 'codex prompt', cwd: project, selected: true }])
  await applySetup({ kind: 'skip', sessionImports: [{ source: 'codex', id: ID }] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh') })
  assert.deepEqual(settings(h).sessionImportQueue, [{ source: 'codex', id: ID }])
})

test('first-run setup offers project MCP servers from sessions it is about to import', async (t) => {
  const h = home(t)
  const project = join(h, 'project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: 'node', args: ['tool.js'] } } }))
  claude(h, ID, 'import this', project)
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  const projectDirs = async () => []
  const state = await setupState({ runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs })
  assert.deepEqual(state.mcpServers.map((server) => [server.name, server.cwd]), [['projtool', project]])
  await applySetup({ kind: 'skip', mcpImports: [{ name: 'projtool', cwd: project }] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs })
  assert.equal(settings(h).mcpImports.length, 1)
  assert.equal(settings(h).mcpImports[0].cwd, project)
})

test('an unrelated save preserves scoped approvals while their project directory is unavailable', async (t) => {
  const h = home(t)
  const project = join(h, 'project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: 'node', args: ['tool.js'] } } }))
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  await applySetup({ kind: 'skip', mcpImports: [{ name: 'projtool', cwd: project }] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs: async () => [] })
  assert.equal(settings(h).mcpImports.length, 1)
  rmSync(project, { recursive: true, force: true })
  await applySetup({ kind: 'skip', mcpImports: [] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs: async () => [] })
  assert.equal(settings(h).mcpImports.length, 1, 'a scoped approval survives a missing project directory')
  assert.equal(settings(h).mcpImports[0].cwd, project)
})

test('a projectDirs lookup failure still scans saved project approvals', async (t) => {
  const h = home(t)
  const project = join(h, 'project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: 'node', args: ['tool.js'] } } }))
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  await applySetup({ kind: 'skip', mcpImports: [{ name: 'projtool', cwd: project }] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs: async () => [project] })
  assert.equal(settings(h).mcpImports.length, 1)
  const failing = async () => { throw new Error('host IPC failed') }
  const state = await setupState({ runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs: failing })
  assert.deepEqual(state.mcpServers.map((server) => [server.name, server.cwd]), [['projtool', project]])
  await applySetup({ kind: 'skip', mcpImports: [{ name: 'projtool', cwd: project }] }, { runtimeDir, env, useKeyring: false, dshHome: join(h, '.dsh'), projectDirs: failing })
  assert.equal(settings(h).mcpImports.length, 1, 'a transient projectDirs failure keeps the approval')
})

test('applySetup revalidates selections and queues IDs without changing existing providers or pending entries', async (t) => {
  const h = home(t)
  claude(h, ID)
  const env = { HOME: h, XDG_CONFIG_HOME: join(h, '.config'), PATH: fakeOpenCode(h) }
  const dshHome = join(h, '.dsh')
  mkdirSync(join(h, '.config/dsh-linux'), { recursive: true })
  writeFileSync(join(h, '.config/dsh-linux/settings.json'), JSON.stringify({ providers: ['deepseek'], sessionImportQueue: [{ source: 'claude-code', id: 'keep' }] }))
  await applySetup({ kind: 'skip', sessionImports: [{ source: 'claude-code', id: ID }] }, { runtimeDir, env, useKeyring: false, dshHome })
  let saved = settings(h)
  assert.deepEqual(saved.providers, ['deepseek'])
  assert.deepEqual(saved.sessionImportQueue, [{ source: 'claude-code', id: 'keep' }, { source: 'claude-code', id: ID }])
  await applySetup({ kind: 'skip' }, { runtimeDir, env, useKeyring: false, dshHome })
  assert.deepEqual(settings(h).sessionImportQueue, saved.sessionImportQueue)
  await assert.rejects(applySetup({ kind: 'skip', sessionImports: [{ source: 'claude-code', id: 'missing' }] }, { runtimeDir, env, useKeyring: false, dshHome }), /no longer available/)
  assert.deepEqual(settings(h).sessionImportQueue, saved.sessionImportQueue)
  assert.deepEqual(settings(h).providers, ['deepseek'])
})
