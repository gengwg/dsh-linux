import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, discoverMcpServers, fingerprint } from '../src/context.js'

async function harness(t, { stall = false, existing = false, projectAtHome = false, effective = false, secondProject = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'context-apply-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const project = projectAtHome ? home : join(home, 'project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: process.execPath, args: ['tool.js'] } } }))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
  const server = discoverMcpServers(env, project).find((s) => s.name === 'projtool')
  const otherProject = join(home, 'project-b')
  const imports = [{ name: 'projtool', cwd: project, fingerprint: fingerprint(server) }]
  if (secondProject) {
    mkdirSync(otherProject, { recursive: true })
    writeFileSync(join(otherProject, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: process.execPath, args: ['tool.js'] } } }))
    const other = discoverMcpServers(env, otherProject).find((s) => s.name === 'projtool')
    imports.push({ name: 'projtool', cwd: otherProject, fingerprint: fingerprint(other) })
  }
  const settingsPath = join(home, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ mcpImports: imports }))
  const working = { current: project }
  const listeners = new Map()
  const parentEffects = []
  const forks = []
  const ctx = {
    logger: { warn() {} },
    on(name, listener) { listeners.set(name, listener) },
    effect(fn) { parentEffects.push(fn()) },
    get(name) { return name === 'agents' && existing ? { list: () => [agent] } : undefined },
    workingDirectory: effective ? { get: () => working.current } : undefined,
  }
  const agentEffects = []
  const agent = {
    session: { header: { cwd: project } },
    ctx: {
      on(name, listener) { listeners.set(name, listener); return () => {} },
      effect(fn) { agentEffects.push(fn()) },
      plugin() {
        let ready
        const fork = {
          disposals: 0,
          await: () => stall ? new Promise((resolve) => { ready = resolve }) : Promise.resolve(),
          async dispose() { fork.disposals++; ready?.([]) },
        }
        forks.push(fork)
        return fork
      },
    },
  }
  await apply(ctx, {
    claudeInstructions: false, memoryGuide: false, memoryServer: 'memory',
    profilePackage: '', settingsPath, credentialsWaitMs: 1,
  })
  return { home, listeners, parentEffects, agentEffects, agent, forks, setDirectory: (dir) => { working.current = dir }, otherProject }
}

test('a home project MCP starts only for the home agent, never on the root context', async (t) => {
  const h = await harness(t, { projectAtHome: true })
  assert.equal(h.forks.length, 0, 'the root context must not start a project server')
  await h.listeners.get('agent/created')({ agent: h.agent, signal: new AbortController().signal })
  assert.equal(h.forks.length, 1)
  const other = { ...h.agent, session: { header: { cwd: join(h.home, 'other') } } }
  await h.listeners.get('agent/created')({ agent: other, signal: new AbortController().signal })
  assert.equal(h.forks.length, 1, 'another project must not inherit the home server')
  await h.parentEffects[0]()
})

test('project MCP starts for an agent that is already live when the plugin mounts', async (t) => {
  const h = await harness(t, { existing: true })
  assert.equal(h.forks.length, 1)
  await h.listeners.get('agent/created')({ agent: h.agent, signal: new AbortController().signal })
  assert.equal(h.forks.length, 1, 'creation and the live-agent scan share one startup')
  await h.parentEffects[0]()
})

test('project MCP forks are disposed with either the parent plugin or their agent', async (t) => {
  const h = await harness(t)
  await h.listeners.get('agent/created')({ agent: h.agent, signal: new AbortController().signal })
  assert.equal(h.forks.length, 1)
  assert.equal(h.parentEffects.length, 1)
  assert.equal(h.agentEffects.length, 1)
  await h.parentEffects[0]()
  assert.equal(h.forks[0].disposals, 1)
  await h.agentEffects[0]()
  assert.equal(h.forks[0].disposals, 1, 'agent cleanup after parent cleanup is a no-op')
})

test('the model pre-step waits for project MCP startup and honors abort', async (t) => {
  const h = await harness(t, { stall: true })
  t.after(() => h.forks.forEach((fork) => fork.dispose()))
  const creationControl = new AbortController()
  const stepControl = new AbortController()
  const creating = h.listeners.get('agent/created')({ agent: h.agent, signal: creationControl.signal })
  let entered = false
  const stepping = h.listeners.get('agent/pre-step')({ agent: h.agent, signal: stepControl.signal }, async () => { entered = true; return { kind: 'enter' } })
  creating.catch(() => {})
  await Promise.resolve()
  stepControl.abort()
  await assert.rejects(stepping, (error) => error.name === 'AbortError')
  assert.equal(entered, false)
  assert.equal(h.forks[0].disposals, 0, 'a secondary waiter does not cancel the shared startup')
  creationControl.abort()
  await assert.rejects(creating, (error) => error.name === 'AbortError')
  assert.equal(h.forks[0].disposals, 1)
})

test('parent disposal aborts and awaits an in-flight project startup', async (t) => {
  const h = await harness(t, { stall: true })
  const control = new AbortController()
  const creating = h.listeners.get('agent/created')({ agent: h.agent, signal: control.signal })
  await h.parentEffects[0]()
  await assert.rejects(creating, (error) => error.name === 'AbortError')
  assert.equal(h.forks[0].disposals, 1)
})

test('aborting agent creation disposes a stalled project MCP startup', async (t) => {
  const h = await harness(t, { stall: true })
  t.after(() => h.forks.forEach((fork) => fork.dispose()))
  const control = new AbortController()
  const creating = h.listeners.get('agent/created')({ agent: h.agent, signal: control.signal })
  await Promise.resolve()
  control.abort()
  const outcome = Promise.race([
    creating,
    new Promise((_, reject) => setTimeout(() => reject(new Error('startup remained pending')), 100)),
  ])
  await assert.rejects(outcome, (error) => error.name === 'AbortError')
  assert.equal(h.forks[0].disposals, 1)
})

test('a session moved to another workspace restarts its project servers on the pre-step', async (t) => {
  const h = await harness(t, { effective: true, secondProject: true })
  await h.listeners.get('agent/created')({ agent: h.agent, signal: new AbortController().signal })
  assert.equal(h.forks.length, 1)
  h.setDirectory(h.otherProject)
  let entered = false
  await h.listeners.get('agent/pre-step')({ agent: h.agent, signal: new AbortController().signal }, async () => { entered = true; return { kind: 'enter' } })
  assert.equal(entered, true)
  assert.equal(h.forks.length, 2, 'the moved workspace gets its own project server')
  assert.equal(h.forks[0].disposals, 1, 'the previous workspace servers are disposed')
  assert.equal(h.forks[1].disposals, 0)
  await h.listeners.get('agent/pre-step')({ agent: h.agent, signal: new AbortController().signal }, async () => ({ kind: 'enter' }))
  assert.equal(h.forks.length, 2, 'an unchanged directory reuses the running server')
  await h.parentEffects[0]()
  assert.equal(h.forks[1].disposals, 1)
})
