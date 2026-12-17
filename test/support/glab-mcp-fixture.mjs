#!/usr/bin/env node
// A stdio MCP stand-in for `glab mcp serve`: one reviewed read and one write.
// Calls and the selected host are logged so the DSH integration is observable.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.env.FIXTURE_LOG
const tools = [
  { name: 'glab_mr_list', description: 'List merge requests.', inputSchema: { type: 'object', properties: { flags: { type: 'object' } } } },
  { name: 'glab_mr_update', description: 'Update a merge request.', inputSchema: { type: 'object', properties: { flags: { type: 'object' } } } },
]
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
createInterface({ input: process.stdin }).on('line', (line) => {
  let req
  try { req = JSON.parse(line) } catch { return }
  if (req.id === undefined) return
  if (req.method === 'initialize') {
    if (log) appendFileSync(log, `${JSON.stringify({ event: 'initialize', host: process.env.GITLAB_HOST })}\n`)
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: req.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'glab-mcp-server', version: '1.0.0' } } })
  } else if (req.method === 'tools/list') {
    if (log) appendFileSync(log, `${JSON.stringify({ event: 'tools/list', host: process.env.GITLAB_HOST })}\n`)
    send({ jsonrpc: '2.0', id: req.id, result: { tools } })
  } else if (req.method === 'tools/call') {
    const name = req.params?.name
    if (!name) {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'missing tool name' } })
      return
    }
    if (!tools.some((tool) => tool.name === name)) {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: `unknown tool: ${name}` } })
      return
    }
    if (log) appendFileSync(log, `${JSON.stringify({ tool: name, args: req.params?.arguments, host: process.env.GITLAB_HOST })}\n`)
    const text = name === 'glab_mr_list' ? 'MR-CANARY' : 'UPDATED'
    send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text }] } })
  } else {
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'method not found' } })
  }
})
