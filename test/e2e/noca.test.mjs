// End-to-end through real headless dsh and a fake NOCA CLI: tools reach the
// model, a view becomes an image attachment, a read route runs without asking,
// and a mutating route never reaches the CLI without an approval channel.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startMockLlm, agentRequestForPrompt } from '../support/mock-llm.mjs'
import { makeHome, runDsh, mockProviderPatch } from '../support/dsh-env.mjs'

const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-linux-bundle']
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const CATALOG = {
  tools: [
    { name: 'computer.screenshot', service: 'computer', method: 'GET', path: '/screenshot/', mutating: false, available: true, description: 'Capture' },
    { name: 'terminal.working_directory_get', service: 'terminal', method: 'GET', path: '/command/working-directory', mutating: false, available: true, description: 'Working directory' },
    { name: 'terminal.command_execute', service: 'terminal', method: 'POST', path: '/command/execute', mutating: true, available: true, description: 'Run a command' },
  ],
}
const readLog = (path) => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []

function fakeNoca(home) {
  const calls = join(home, 'noca-calls.jsonl')
  const path = join(home, 'noca-fake')
  writeFileSync(path, `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n')
if (args[0] === 'sandbox' && args[1] === 'tools') {
  process.stdout.write(JSON.stringify(${JSON.stringify(CATALOG)}))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'session' && args[2] === 'status') {
  process.stdout.write(JSON.stringify({ session_id: 's1', status: 'running', request_count: 0, error_count: 0, requests: [] }))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'session' && args[2] === 'terminate') {
  process.stdout.write(JSON.stringify({ session_id: 's1', status: args[args.indexOf('--status') + 1] ?? 'succeeded', request_count: 0, error_count: 0, requests: [] }))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'view') {
  process.stdout.write(JSON.stringify({ session_id: 's1', seq: 1, path: '/tmp/shot.png', width: 1, height: 1, state_id: 'state-e2e', media_type: 'image/png', screenshot: ${JSON.stringify(PNG)} }))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'send') {
  process.stdout.write(JSON.stringify({ session_id: 's1', seq: 2, service: args[args.indexOf('--service') + 1], method: args[args.indexOf('--method') + 1], path: args[args.indexOf('--path') + 1], route: 'fake', mutating: false, status_code: 200, headers: {}, body: { result: 'WORKDIR-OK' } }))
  process.exit(0)
}
process.stderr.write('unexpected noca args: ' + JSON.stringify(args) + '\\n')
process.exit(1)
`, { mode: 0o755 })
  return { path, calls }
}

function modelPatch(url) {
  return mockProviderPatch(url).replace('          - id: mock-model\n', '          - id: mock-model\n            input: [text, image]\n')
}

test('noca tools reach the model, views become images, read routes run, mutations wait for approval', async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  const llmLog = join(h.home, 'llm.jsonl')
  const fake = fakeNoca(h.home)
  const llm = await startMockLlm({ log: llmLog, rules: [
    { when: 'view the desktop', reply: { tool: 'noca_view', args: {} } },
    { when: 'NOCA desktop screenshot', reply: { tool: 'noca_request', args: { service: 'terminal', method: 'GET', path: '/command/working-directory' } } },
    { when: 'WORKDIR-OK', reply: { text: 'NOCA-READ-DONE' } },
    { when: 'run a command', reply: { tool: 'noca_request', args: { service: 'terminal', method: 'POST', path: '/command/execute', body: { command: 'touch /tmp/should-not-run', timeout: 15 } } } },
    { when: 'end the session', reply: { tool: 'noca_session', args: { action: 'terminate' } } },
    { when: (text) => /requires approval, but no approval channel is available|APPROVAL_UNAVAILABLE/.test(text), reply: { text: 'NOCA-HELD' } },
  ] })
  try {
    writeFileSync(join(h.dir, 'cordis.patch.yml'), modelPatch(llm.url))
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true, noca: { sandbox: 'noca-test', command: fake.path } }))
    const env = h.env()
    const first = await runDsh(h, ['view the desktop'], { cwd: join(h.home, 'proj'), env, timeoutMs: 180000 })
    assert.equal(first.code, 0, first.stderr)
    assert.match(first.stdout, /NOCA-READ-DONE/)
    const requests = readLog(llmLog)
    const firstRequest = agentRequestForPrompt(requests, 'view the desktop')
    assert.ok(firstRequest.tools.some((tool) => tool.function.name === 'noca_view'))
    assert.ok(firstRequest.tools.some((tool) => tool.function.name === 'noca_request'))
    assert.ok(JSON.stringify(requests).includes('image_url') && JSON.stringify(requests).includes('data:image/'), 'the model never received the screenshot image')
    assert.ok(JSON.stringify(requests).includes('state-e2e'), 'the model never received the state id')
    const calls = readLog(fake.calls).map((args) => args.join(' '))
    assert.ok(calls.some((call) => call.startsWith('task view ')), 'noca_view did not invoke NOCA')
    assert.ok(calls.some((call) => call.startsWith('task send noca-test --service terminal --method GET --path /command/working-directory')), 'the read route did not run')

    const second = await runDsh(h, ['run a command'], { cwd: join(h.home, 'proj'), env, timeoutMs: 180000 })
    assert.equal(second.code, 0, second.stderr)
    assert.match(second.stdout, /NOCA-HELD/)
    const after = readLog(fake.calls).map((args) => args.join(' '))
    assert.ok(!after.some((call) => call.includes('/command/execute')), 'a mutating request reached NOCA without approval')
    const heldRequest = readLog(llmLog).filter((request) => JSON.stringify(request).includes('noca_request')).at(-1)
    const heldJson = JSON.stringify(heldRequest)
    assert.match(heldJson, /\/command\/execute/, 'the model did not request the mutating route')
    assert.match(heldJson, /requires approval, but no approval channel is available/, 'the model did not see the approval refusal')

    const third = await runDsh(h, ['end the session'], { cwd: join(h.home, 'proj'), env, timeoutMs: 180000 })
    assert.equal(third.code, 0, third.stderr)
    assert.match(third.stdout, /NOCA-HELD/)
    const afterTerminate = readLog(fake.calls).map((args) => args.join(' '))
    assert.ok(!afterTerminate.some((call) => call.startsWith('task session terminate')), 'session termination reached NOCA without approval')
    const terminateRequest = readLog(llmLog).filter((request) => JSON.stringify(request).includes('noca_session')).at(-1)
    const terminateJson = JSON.stringify(terminateRequest)
    assert.match(terminateJson, /terminate/, 'the model did not request session termination')
    assert.match(terminateJson, /requires approval, but no approval channel is available/, 'the model did not see the termination refusal')
  } finally {
    await llm.close()
    h.cleanup()
  }
})

test('no noca tools are offered without settings', async () => {
  const h = makeHome({ bundles: BUNDLES, files: { 'proj/.git/HEAD': 'ref: refs/heads/main\n' } })
  const llmLog = join(h.home, 'llm.jsonl')
  const llm = await startMockLlm({ log: llmLog, rules: [{ when: 'hello', reply: { text: 'NO-NOCA' } }] })
  try {
    writeFileSync(join(h.dir, 'cordis.patch.yml'), mockProviderPatch(llm.url))
    mkdirSync(join(h.home, '.config/dsh-linux'), { recursive: true })
    writeFileSync(join(h.home, '.config/dsh-linux/settings.json'), JSON.stringify({ setupDone: true }))
    const result = await runDsh(h, ['hello'], { cwd: join(h.home, 'proj'), env: h.env(), timeoutMs: 120000 })
    assert.equal(result.code, 0, result.stderr)
    const request = agentRequestForPrompt(readLog(llmLog), 'hello')
    const names = request.tools.map((tool) => tool.function.name)
    assert.ok(!names.some((name) => name.startsWith('noca_')), `unexpected NOCA tools: ${names.filter((n) => n.startsWith('noca_'))}`)
  } finally {
    await llm.close()
    h.cleanup()
  }
})
