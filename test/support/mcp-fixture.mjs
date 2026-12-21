#!/usr/bin/env node
// A minimal stdio MCP server with one read tool and one write tool. Every call
// is appended to $FIXTURE_LOG so tests can prove what actually executed.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.env.FIXTURE_LOG
const tools = [
  { name: 'list_items', description: 'List items.', inputSchema: { type: 'object', properties: {} } },
  { name: 'send_message', description: 'Send a message to someone.', inputSchema: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'text'] } },
]
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
createInterface({ input: process.stdin }).on('line', (line) => {
  let req
  try { req = JSON.parse(line) } catch { return }
  if (req.id === undefined) return
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: req.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } } })
  } else if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id, result: { tools } })
  } else if (req.method === 'tools/call') {
    if (log) appendFileSync(log, `${JSON.stringify({ tool: req.params.name, args: req.params.arguments, cwd: process.cwd() })}\n`)
    const text = req.params.name === 'list_items' ? 'ITEMS-CANARY: apple, pear' : 'SENT'
    send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text }] } })
  } else {
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } })
  }
})
