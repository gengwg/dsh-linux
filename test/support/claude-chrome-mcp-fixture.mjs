#!/usr/bin/env node
// A stdio MCP server impersonating `Claude in Chrome 1.0.0` (the serverInfo
// observed from `claude --claude-in-chrome-mcp` against Claude Code 2.1.346).
// It exposes the 20 discovered tools with the required fields and input types
// needed by the tests so valid inputs cannot fail schema validation. Every
// tools/call — and, for
// browser_batch, every nested action — is appended to
// $CLAUDE_CHROME_FIXTURE_LOG so end-to-end tests can prove which calls
// actually reached the server.
//
// stdout carries protocol only. Schema-invalid inputs are rejected with a
// JSON-RPC error rather than silently passing, so a denial assertion cannot
// be satisfied by an input-shape mistake.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.env.CLAUDE_CHROME_FIXTURE_LOG
const startLog = process.env.CLAUDE_CHROME_FIXTURE_START_LOG
if (startLog) appendFileSync(startLog, `${JSON.stringify({ event: 'process_started' })}\n`)

const object = (properties, required = []) => ({ type: 'object', properties, required })
const tabId = { type: 'number', description: 'Tab ID' }

// The 20 tool names observed from `claude --claude-in-chrome-mcp` against
// Claude Code 2.1.346. Only the fields needed to prove the denial boundary
// are modeled faithfully: required `tabId`, the JavaScript `action` literal,
// and `browser_batch`'s `{ name, input }` item shape. Other properties are
// preserved as optional so faithful calls still validate.
const tools = [
  { name: 'javascript_tool', inputSchema: object({
    action: { type: 'string', description: "Must be 'javascript_exec'" },
    text: { type: 'string' },
    tabId,
  }, ['action', 'text', 'tabId']) },
  { name: 'read_page', inputSchema: object({
    tabId,
    filter: { type: 'string', enum: ['interactive', 'all'] },
    depth: { type: 'number' },
    ref_id: { type: 'string' },
    max_chars: { type: 'number' },
  }, ['tabId']) },
  { name: 'find', inputSchema: object({ query: { type: 'string' }, tabId }, ['query', 'tabId']) },
  { name: 'form_input', inputSchema: object({
    ref: { type: 'string' },
    value: { type: ['string', 'boolean', 'number'] },
    tabId,
  }, ['ref', 'value', 'tabId']) },
  { name: 'computer', inputSchema: object({
    action: { type: 'string', enum: ['left_click', 'right_click', 'type', 'screenshot', 'wait', 'scroll', 'key', 'left_click_drag', 'double_click', 'triple_click', 'zoom', 'scroll_to', 'hover'] },
    coordinate: { type: 'array', items: { type: 'number' } },
    text: { type: 'string' },
    duration: { type: 'number' },
    scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
    scroll_amount: { type: 'number' },
    start_coordinate: { type: 'array', items: { type: 'number' } },
    region: { type: 'array', items: { type: 'number' } },
    scale: { type: 'number' },
    repeat: { type: 'number' },
    ref: { type: 'string' },
    modifiers: { type: 'string' },
    tabId,
    save_to_disk: { type: 'boolean' },
  }, ['action', 'tabId']) },
  { name: 'browser_batch', inputSchema: object({
    actions: {
      type: 'array',
      minItems: 1,
      items: object({ name: { type: 'string' }, input: { type: 'object' } }, ['name', 'input']),
    },
  }, ['actions']) },
  { name: 'navigate', inputSchema: object({
    url: { type: 'string' },
    tabId,
    force: { type: 'boolean' },
  }, ['url']) },
  { name: 'resize_window', inputSchema: object({
    width: { type: 'number' },
    height: { type: 'number' },
    tabId,
  }, ['width', 'height', 'tabId']) },
  { name: 'gif_creator', inputSchema: object({
    action: { type: 'string', enum: ['start_recording', 'stop_recording', 'export', 'clear'] },
    tabId,
    download: { type: 'boolean' },
    filename: { type: 'string' },
    options: { type: 'object' },
  }, ['action', 'tabId']) },
  { name: 'upload_image', inputSchema: object({
    imageId: { type: 'string' },
    ref: { type: 'string' },
    coordinate: { type: 'array', items: { type: 'number' } },
    tabId,
    filename: { type: 'string' },
  }, ['imageId', 'tabId']) },
  { name: 'get_page_text', inputSchema: object({ tabId, max_chars: { type: 'number' } }, ['tabId']) },
  { name: 'tabs_context_mcp', inputSchema: object({ createIfEmpty: { type: 'boolean' } }, []) },
  { name: 'tabs_create_mcp', inputSchema: object({}, []) },
  { name: 'tabs_close_mcp', inputSchema: object({ tabId: { type: 'integer' } }, ['tabId']) },
  { name: 'read_console_messages', inputSchema: object({
    tabId,
    onlyErrors: { type: 'boolean' },
    clear: { type: 'boolean' },
    pattern: { type: 'string' },
    limit: { type: 'number' },
  }, ['tabId']) },
  { name: 'read_network_requests', inputSchema: object({
    tabId,
    urlPattern: { type: 'string' },
    clear: { type: 'boolean' },
    limit: { type: 'number' },
  }, ['tabId']) },
  { name: 'file_upload', inputSchema: object({
    paths: { type: 'array', items: { type: 'string' } },
    ref: { type: 'string' },
    tabId,
  }, ['paths', 'ref', 'tabId']) },
  { name: 'switch_browser', inputSchema: object({}, []) },
  { name: 'list_connected_browsers', inputSchema: object({}, []) },
  { name: 'select_browser', inputSchema: object({ deviceId: { type: 'string' } }, ['deviceId']) },
]

const byName = new Map(tools.map((t) => [t.name, t]))
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

// Validate the arguments against the declared schema. The fixture is strict
// about required fields and the few load-bearing types (numeric tabId,
// javascript_exec literal, { name, input } batch items) so that a test which
// passes only because inputs were invalid cannot accidentally satisfy the
// denial assertions.
function validate(name, args) {
  const tool = byName.get(name)
  if (!tool) return `unknown tool ${name}`
  if (!isObject(args)) return 'arguments must be an object'
  const schema = tool.inputSchema
  for (const key of schema.required ?? []) {
    if (!(key in args)) return `missing required field ${key}`
  }
  if ('tabId' in (schema.properties ?? {}) && 'tabId' in args) {
    if (typeof args.tabId !== 'number' || Number.isNaN(args.tabId)) return 'tabId must be a number'
  }
  if (name === 'javascript_tool' && args.action !== 'javascript_exec') {
    return "action must be 'javascript_exec'"
  }
  if (name === 'browser_batch') {
    if (!Array.isArray(args.actions) || args.actions.length < 1) return 'actions must be a non-empty array'
    for (const item of args.actions) {
      if (!isObject(item)) return 'each batch action must be an object'
      if (typeof item.name !== 'string') return 'batch action.name must be a string'
      if (!isObject(item.input)) return 'batch action.input must be an object'
      if (item.name === 'browser_batch') return 'browser_batch cannot be nested'
      const nested = validate(item.name, item.input)
      if (nested) return `batch action ${item.name}: ${nested}`
    }
  }
  return null
}

// What text to return to the caller for a successful top-level call.
// read_page emits PAGE-CANARY; JavaScript emits JS-EXECUTED so a control run
// can prove the call actually executed (the denial path never produces it).
// browser_batch emits BATCH-DONE plus the inner results, so the model can
// observe the batched JavaScript actually ran in the control run.
function callTop(name, args) {
  if (log) appendFileSync(log, `${JSON.stringify({ tool: name, args })}\n`)
  if (name === 'read_page') return 'PAGE-CANARY: heading, paragraph, link'
  if (name === 'javascript_tool') return 'JS-EXECUTED'
  if (name === 'browser_batch') {
    const results = []
    for (const item of args.actions) results.push(callTop(item.name, item.input))
    return `BATCH-DONE\n${results.join('\n')}`
  }
  if (name === 'get_page_text') return 'PAGE-TEXT-CANARY'
  if (name === 'list_connected_browsers') return JSON.stringify([{ deviceId: 'local', displayName: 'Local Chrome', inUse: true }])
  if (name === 'tabs_context_mcp') return JSON.stringify({ tabs: args.createIfEmpty ? [{ id: 1 }] : [] })
  return 'OK'
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let req
  try { req = JSON.parse(line) } catch { return }
  if (req.id === undefined) return
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0', id: req.id,
      result: {
        protocolVersion: req.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: { listChanged: true }, logging: {} },
        serverInfo: { name: 'Claude in Chrome', version: '1.0.0' },
      },
    })
  } else if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id, result: { tools } })
  } else if (req.method === 'tools/call') {
    const { name, arguments: args } = req.params ?? {}
    const err = validate(name, args)
    if (err) {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: `Invalid params: ${err}` } })
      return
    }
    const text = callTop(name, args)
    send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text }] } })
  } else {
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } })
  }
})
