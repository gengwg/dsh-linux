import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import settings from '../src/settings.cjs'
import {
  apply, Config, decodeScreenshot, matchRoute, requestDecision, routeTable, runNoca, validateRequest, validLitePath,
} from '../src/noca.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

const CATALOG = {
  tools: [
    { name: 'computer.screenshot', service: 'computer', method: 'GET', path: '/screenshot/', mutating: false, available: true, description: 'Capture' },
    { name: 'computer.mouse_click', service: 'computer', method: 'POST', path: '/mouse/click', mutating: true, available: true, description: 'Click' },
    { name: 'browser.current_state', service: 'browser', method: 'POST', path: '/state/get_current_state', mutating: false, available: true, description: 'State' },
    { name: 'browser.navigate', service: 'browser', method: 'POST', path: '/navigation/go_to_url', mutating: true, available: true, description: 'Open' },
    { name: 'terminal.command_execute', service: 'terminal', method: 'POST', path: '/command/execute', mutating: true, available: true, description: 'Run' },
    { name: 'terminal.operation_status', service: 'terminal', method: 'GET', path: '/operation/{operation_id}', mutating: false, available: true, description: 'Status' },
    { name: 'terminal.unavailable', service: 'terminal', method: 'GET', path: '/unavailable', mutating: false, available: false, description: 'Unavailable' },
  ],
}

function makeCli(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'noca-plugin-'))
  const path = join(dir, 'noca')
  const log = join(dir, 'calls.jsonl')
  const session = join(dir, 'session')
  const script = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
const catalog = ${JSON.stringify(options.catalog ?? CATALOG)}
const sessionPath = ${JSON.stringify(session)}
const view = ${JSON.stringify(options.view ?? {
    session_id: 's1', seq: 1, path: '/tmp/shot.png', width: 1, height: 1,
    state_id: 'state-1', media_type: 'image/png', screenshot: PNG.toString('base64'),
  })}
const send = ${JSON.stringify(options.send ?? {
    session_id: 's1', seq: 2, service: 'browser', method: 'POST', path: '/state/get_current_state',
    route: 'browser.current_state', mutating: false, status_code: 200, headers: { 'content-type': 'application/json' },
    body: { result: 'PAGE-CANARY' },
  })}
const fail = (message, code = 1) => { process.stderr.write(message + '\\n'); process.exit(code) }
if (args[0] === 'sandbox' && args[1] === 'tools') {
  if (${JSON.stringify(!!options.catalogError)}) fail('Error: catalog unavailable', 2)
  process.stdout.write(JSON.stringify(catalog))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'session' && args[2] === 'status') {
  if (fs.existsSync(sessionPath)) {
    process.stdout.write(JSON.stringify({ session_id: 's1', status: 'running', request_count: 1, error_count: 0, requests: [] }))
    process.exit(0)
  }
  fail('Error: noca-agent: session_not_found: session_not_found')
}
if (args[0] === 'task' && args[1] === 'session' && args[2] === 'start') {
  fs.writeFileSync(sessionPath, 'running')
  process.stdout.write(JSON.stringify({ session_id: 's1', status: 'running', request_count: 0, error_count: 0, requests: [] }))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'session' && args[2] === 'terminate') {
  fs.rmSync(sessionPath, { force: true })
  process.stdout.write(JSON.stringify({ session_id: 's1', status: args[args.indexOf('--status') + 1] ?? 'succeeded', request_count: 1, error_count: 0, requests: [] }))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'view') {
  process.stdout.write(JSON.stringify(view))
  process.exit(0)
}
if (args[0] === 'task' && args[1] === 'send') {
  process.stdout.write(JSON.stringify(send))
  process.exit(0)
}
fail('unexpected args: ' + JSON.stringify(args))
`
  writeFileSync(path, script, { mode: 0o755 })
  return { dir, path, log, session, calls: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [], cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function fakeCtx({ withAttachments = true } = {}) {
  const tools = new Map()
  const handlers = new Map()
  const saved = []
  const attachments = {
    saveImage: async (input) => {
      saved.push(input)
      return { attachmentId: 'att-1', mediaType: input.mediaType, bytes: input.data.length, width: 1, height: 1, name: input.name }
    },
  }
  return {
    tools,
    handlers,
    saved,
    ctx: {
      tools: { register: (tool) => { tools.set(tool.name, tool); return () => {} } },
      on: (event, handler) => { handlers.set(event, handler); return () => {} },
      get: (service) => service === 'attachments' && withAttachments ? attachments : undefined,
    },
  }
}

const exec = { name: 'noca_request', arguments: {}, signal: new AbortController().signal }

test('noca settings are opt-in and validated', () => {
  const home = mkdtempSync(join(tmpdir(), 'noca-settings-'))
  try {
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
    const file = settings.settingsPath(env)
    mkdirSync(join(file, '..'), { recursive: true })
    for (const value of [undefined, { noca: {} }, { noca: { sandbox: 'BAD' } }, { noca: { sandbox: 'abc-' } }, { noca: { sandbox: 'a'.repeat(20) } }, { noca: { sandbox: 'ok', enabled: false } }]) {
      writeFileSync(file, JSON.stringify(value ?? {}))
      assert.equal(settings.nocaSettings(env), undefined, JSON.stringify(value))
      assert.deepEqual(settings.nocaConfig(env), { sandbox: '', command: 'noca' })
    }
    writeFileSync(file, JSON.stringify({ noca: { sandbox: 'cua-1' } }))
    assert.deepEqual(settings.nocaSettings(env), { sandbox: 'cua-1', command: 'noca' })
    writeFileSync(file, JSON.stringify({ noca: { sandbox: 'cua-1', command: '~/bin/noca' } }))
    assert.deepEqual(settings.nocaSettings(env), { sandbox: 'cua-1', command: join(home, 'bin/noca') })
    writeFileSync(file, JSON.stringify({ noca: { sandbox: 'cua-1', command: '/opt/noca' } }))
    assert.deepEqual(settings.nocaSettings(env), { sandbox: 'cua-1', command: '/opt/noca' })
    writeFileSync(file, JSON.stringify({ noca: { sandbox: 'cua-1', command: 'noca' } }))
    assert.deepEqual(settings.nocaSettings(env), { sandbox: 'cua-1', command: 'noca' })
    for (const command of ['./noca', 'bin/noca', '..\\noca']) {
      writeFileSync(file, JSON.stringify({ noca: { sandbox: 'cua-1', command } }))
      assert.equal(settings.nocaSettings(env), undefined, command)
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('route table uses NOCA mutating flags and parameterized routes', () => {
  const routes = routeTable(CATALOG)
  assert.equal(matchRoute(routes, 'terminal', 'GET', '/operation/op-1')?.name, 'terminal.operation_status')
  assert.equal(matchRoute(routes, 'terminal', 'GET', '/operation/..'), undefined)
  assert.equal(matchRoute(routes, 'terminal', 'GET', '/unavailable'), undefined, 'unavailable routes do not match')
  assert.equal(validLitePath('/file/a?b'), false)
  assert.equal(validLitePath('/file/../b'), false)
  assert.equal(validLitePath('/file/b'), true)
  assert.equal(validLitePath(`/${'a'.repeat(1024)}`), false)
  assert.throws(() => routeTable({ tools: [{}] }), /invalid route/)
})

test('request validation refuses malformed routes before execution', () => {
  assert.equal(validateRequest({ service: 'computer', method: 'GET', path: '/screenshot/' }), undefined)
  assert.equal(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click' }), undefined)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', timeout: 601 }), /timeout/)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', params: ['noequals'] }), /param/)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', params: ['--sandbox=other'] }), /each param/)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', params: Array.from({ length: 65 }, () => 'a=1') }), /at most 64/)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', params: [`a=${'x'.repeat(17000)}`] }), /exceed/)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', body: 'x'.repeat(65 * 1024) }), /exceeds/)
  assert.match(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', body: 'x'.repeat(600 * 1024) }), /exceeds/)
  assert.equal(validateRequest({ service: 'computer', method: 'POST', path: '/mouse/click', body: { x: 1 }, params: ['a=1'], timeout: 5 }), undefined)
})

test('requestDecision allows only catalog non-mutating routes; unknown and unreadable catalogs ask', () => {
  const routes = routeTable(CATALOG)
  assert.equal(requestDecision({ service: 'browser', method: 'POST', path: '/state/get_current_state', body: {} }, { routes, sandbox: 'cua-1' }).action, 'allow')
  const click = requestDecision({ service: 'computer', method: 'POST', path: '/mouse/click', body: { state_id: 's', target: { focused: true } } }, { routes, sandbox: 'cua-1' })
  assert.equal(click.action, 'ask')
  assert.match(click.reason, /mouse\/click/)
  assert.match(click.reason, /computer\.mouse_click/)
  assert.match(click.reason, /cua-1/)
  assert.match(click.reason, /request=sha256:[a-f0-9]{64}/)
  assert.equal(requestDecision({ service: 'computer', method: 'POST', path: '/new-route', body: {} }, { routes, sandbox: 'cua-1' }).action, 'ask')
  assert.match(requestDecision({ service: 'computer', method: 'POST', path: '/mouse/click', body: { command: 'one' } }, { routes, sandbox: 'cua-1' }).reason, /body=\{\"command\":\"one\"\}/)
  assert.notEqual(
    requestDecision({ service: 'computer', method: 'POST', path: '/mouse/click', body: { command: 'one' } }, { routes, sandbox: 'cua-1' }).reason,
    requestDecision({ service: 'computer', method: 'POST', path: '/mouse/click', body: { command: 'two' } }, { routes, sandbox: 'cua-1' }).reason,
  )
  const long = requestDecision({ service: 'computer', method: 'POST', path: '/mouse/click', body: { command: `${'a'.repeat(5000)}touch /tmp/tail` } }, { routes, sandbox: 'cua-1' })
  assert.match(long.reason, /characters omitted/)
  assert.match(long.reason, /touch \/tmp\/tail/)
  const failed = requestDecision({ service: 'browser', method: 'POST', path: '/state/get_current_state', body: { q: 'x' }, params: ['a=1'] }, { routes: undefined, sandbox: 'cua-1', catalogError: 'gateway down' })
  assert.match(failed.reason, /gateway down/)
  assert.match(failed.reason, /params=a=1/)
  assert.match(failed.reason, /body=\{\"q\":\"x\"\}/)
  assert.match(failed.reason, /request=sha256:[a-f0-9]{64}/)
  const overlap = routeTable({ tools: [
    { name: 'things.template', service: 'browser', method: 'GET', path: '/things/{id}', mutating: false, available: true, description: 'template' },
    { name: 'things.special', service: 'browser', method: 'GET', path: '/things/special', mutating: true, available: true, description: 'special' },
  ] })
  assert.equal(requestDecision({ service: 'browser', method: 'GET', path: '/things/special' }, { routes: overlap, sandbox: 'cua-1' }).action, 'ask')
  const hugeReason = requestDecision({
    service: 'browser',
    method: 'GET',
    path: `/${'a'.repeat(1023)}`,
    params: [`a=${'x'.repeat(8000)}`, `b=${'x'.repeat(8000)}`],
    body: 'x'.repeat(65534),
  }, { routes, sandbox: 'cua-1' }).reason
  assert.ok(hugeReason.length <= 10_000, `approval reason is ${hugeReason.length} characters`)
  assert.match(hugeReason, /request=sha256:[a-f0-9]{64}/)
  assert.equal(requestDecision({ service: 'computer', method: 'GET', path: '/bad path' }, { routes, sandbox: 'cua-1' }).action, 'deny')
})

test('runNoca runs without a shell, reports failures, and handles missing binaries', async () => {
  const fake = makeCli()
  try {
    const result = await runNoca(fake.path, ['sandbox', 'tools', 's1', '-o', 'json'], { timeoutMs: 5000 })
    assert.equal(result.exitCode, 0)
    assert.deepEqual(fake.calls()[0], ['sandbox', 'tools', 's1', '-o', 'json'])
    assert.equal(JSON.parse(result.stdout).tools.length, CATALOG.tools.length)
    const missing = await runNoca(join(fake.dir, 'does-not-exist'), [], { timeoutMs: 5000 })
    assert.ok(missing.error)
    const failed = await runNoca(fake.path, ['task', 'session', 'status', 's1'], { timeoutMs: 5000 })
    assert.equal(failed.exitCode, 1)
    assert.match(failed.stderr, /session_not_found/)
  } finally { fake.cleanup() }
})

test('screenshot decoding refuses malformed base64 and oversized images', () => {
  assert.deepEqual(decodeScreenshot(PNG.toString('base64')), PNG)
  assert.throws(() => decodeScreenshot('not base64!'), /invalid base64/)
  assert.throws(() => decodeScreenshot('AAAA===='), /invalid base64/)
  assert.throws(() => decodeScreenshot(''), /invalid base64/)
  assert.throws(() => decodeScreenshot(Buffer.alloc(5).toString('base64'), 4), /oversized/)
})

test('plugin tools, session auto-start, approval gate, and screenshot attachment', async () => {
  const fake = makeCli()
  try {
    const { ctx, tools, handlers, saved } = fakeCtx()
    apply(ctx, { sandbox: 'cua-1', command: fake.path, timeoutMs: 5000, maxOutputChars: 30000 })
    assert.deepEqual([...tools.keys()].sort(), ['noca_request', 'noca_session', 'noca_tools', 'noca_view'])
    const pre = handlers.get('tools/pre-execute')
    assert.equal(typeof pre, 'function')

    // Route discovery uses a fresh catalog and can filter by service.
    const discovery = await tools.get('noca_tools').execute({}, exec)
    assert.equal(discovery.sandbox, 'cua-1')
    assert.equal(discovery.tools.length, CATALOG.tools.length)
    assert.equal(discovery.tools.find((route) => route.name === 'computer.mouse_click').mutating, true)
    const browserOnly = await tools.get('noca_tools').execute({ service: 'browser' }, exec)
    assert.deepEqual(browserOnly.tools.map((route) => route.name), ['browser.current_state', 'browser.navigate'])

    // Read route: the pre-execute check calls next() (no approval) and execute sends it.
    const read = { service: 'browser', method: 'POST', path: '/state/get_current_state', body: { session_id: 'b1' } }
    assert.deepEqual(await pre({ name: 'noca_request', arguments: read, signal: exec.signal }, async () => ({ kind: 'allow' })), { kind: 'allow' })
    // Mutation: ask, and the reason names the exact operation.
    const click = { service: 'computer', method: 'POST', path: '/mouse/click', body: { state_id: 'state-1', target: { focused: true } } }
    const ask = await pre({ name: 'noca_request', arguments: click, signal: exec.signal }, async () => ({ kind: 'allow' }))
    assert.equal(ask.kind, 'ask')
    assert.match(ask.reason, /mouse\/click/)
    // Each approval decision reads the live catalog; there is no cached classification.
    assert.equal(fake.calls().filter((c) => c[0] === 'sandbox' && c[1] === 'tools').length, 4)
    // Invalid args are refused without an approval prompt.
    const denied = await pre({ name: 'noca_request', arguments: { service: 'computer', method: 'GET', path: '/screenshot/?x=1' }, signal: exec.signal }, async () => ({ kind: 'allow' }))
    assert.equal(denied.kind, 'deny')
    // Other tools are untouched by the approval hook.
    assert.deepEqual(await pre({ name: 'noca_view', arguments: {}, signal: exec.signal }, async () => ({ kind: 'allow' })), { kind: 'allow' })
    assert.deepEqual(await pre({ name: 'noca_session', arguments: { action: 'status' }, signal: exec.signal }, async () => ({ kind: 'allow' })), { kind: 'allow' })
    const terminateAsk = await pre({ name: 'noca_session', arguments: { action: 'terminate' }, signal: exec.signal }, async () => ({ kind: 'allow' }))
    assert.equal(terminateAsk.kind, 'ask')
    assert.match(terminateAsk.reason, /Lite session/)
    assert.match(terminateAsk.reason, /cua-1/)

    // A read request starts a session, sends the route, and returns NOCA's data.
    const result = await tools.get('noca_request').execute(read, exec)
    assert.equal(result.body.result, 'PAGE-CANARY')
    assert.equal(result.status_code, 200)
    const calls = fake.calls()
    assert.deepEqual(calls.slice(-4).map((c) => c.slice(0, 3)), [
      ['sandbox', 'tools', 'cua-1'],
      ['task', 'session', 'status'],
      ['task', 'session', 'start'],
      ['task', 'send', 'cua-1'],
    ])
    const sendArgs = calls.at(-1)
    assert.deepEqual(sendArgs.slice(0, 8), ['task', 'send', 'cua-1', '--service', 'browser', '--method', 'POST', '--path'])
    assert.ok(sendArgs.includes('/state/get_current_state'))
    assert.equal(sendArgs[sendArgs.indexOf('--json') + 1], '{"session_id":"b1"}')

    // Screenshot: view returns the image as a durable attachment, not base64 text.
    const view = await tools.get('noca_view').execute({}, exec)
    assert.equal(view.state_id, 'state-1')
    assert.equal(view.image.attachmentId, 'att-1')
    assert.ok(saved.some((item) => item.data.equals(PNG) && item.mediaType === 'image/png'))
    const rendered = tools.get('noca_view').output.render({}, view)
    assert.equal(rendered[0].type, 'text')
    assert.equal(rendered[1].type, 'image')
    assert.equal(rendered[1].attachment.attachmentId, 'att-1')
    assert.match(rendered[0].text, /state-1/)

    // Direct screenshot through noca_request is redirected to noca_view.
    await assert.rejects(
      tools.get('noca_request').execute({ service: 'computer', method: 'GET', path: '/screenshot/' }, exec),
      /Use noca_view/,
    )

    // Session tool is idempotent on start, reports none after terminate, and terminate accepts a final status.
    const start = await tools.get('noca_session').execute({ action: 'start' }, exec)
    assert.equal(start.status, 'running')
    const terminated = await tools.get('noca_session').execute({ action: 'terminate', finalStatus: 'failed' }, exec)
    assert.equal(terminated.status, 'failed')
    assert.deepEqual(await tools.get('noca_session').execute({ action: 'status' }, exec), { status: 'none' })
  } finally { fake.cleanup() }
})

test('catalog failure asks instead of silently allowing a route', async () => {
  const fake = makeCli({ catalogError: true })
  try {
    const { ctx, handlers } = fakeCtx()
    apply(ctx, { sandbox: 'cua-1', command: fake.path, timeoutMs: 5000, maxOutputChars: 30000 })
    const pre = handlers.get('tools/pre-execute')
    const decision = await pre({
      name: 'noca_request',
      arguments: { service: 'browser', method: 'POST', path: '/state/get_current_state', body: {} },
      signal: exec.signal,
    }, async () => ({ kind: 'allow' }))
    assert.equal(decision.kind, 'ask')
    assert.match(decision.reason, /cannot be verified as read-only/)
  } finally { fake.cleanup() }
})

test('tool schema accepts the declared config shape and refuses an invalid sandbox', () => {
  assert.equal(Config({}).sandbox, '')
  assert.equal(Config({ sandbox: 'cua-1' }).command, 'noca')
  const { ctx, tools } = fakeCtx()
  apply(ctx, { sandbox: 'INVALID', command: 'noca', timeoutMs: 5000, maxOutputChars: 30000 })
  assert.equal(tools.size, 0)
})

test('noca_view requires attachment storage before running NOCA', async () => {
  const cli = makeCli()
  try {
    const { ctx, tools } = fakeCtx({ withAttachments: false })
    apply(ctx, { sandbox: 'cua-1', command: cli.path, timeoutMs: 5000, maxOutputChars: 30000 })
    await assert.rejects(
      () => tools.get('noca_view').execute({}, { ...exec, name: 'noca_view' }),
      /attachment storage/,
    )
    assert.deepEqual(cli.calls(), [])
  } finally { cli.cleanup() }
})
