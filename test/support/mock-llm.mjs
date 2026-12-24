// A scripted OpenAI-compatible chat-completions endpoint for offline end-to-end
// tests. Each request is answered by the first rule whose `when` matches the
// latest user or tool message; every request body is appended to a JSONL log
// so tests can assert what the model was actually shown.
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'

const contentText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('\n') : '')

export function mainAgentRequests(requests) {
  return requests.filter((request) => Array.isArray(request.tools))
}

export function agentRequestForPrompt(requests, prompt, { last = false } = {}) {
  const matches = mainAgentRequests(requests).filter((request) => JSON.stringify(request.messages).includes(prompt))
  return last ? matches.at(-1) : matches[0]
}

// Everything the model received since its own last turn: the user prompt plus
// any reminders the harness appended, or the tool results it is answering.
function lastTurnText(messages) {
  const parts = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'assistant') break
    if (m.role === 'user' || m.role === 'tool') parts.unshift(contentText(m.content))
  }
  return parts.join('\n')
}

function chunk(id, delta, finish = null) {
  return `data: ${JSON.stringify({
    id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`
}

export function startMockLlm({ rules = [], log, port = 0 } = {}) {
  let calls = 0
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }))
      return
    }
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      let parsed
      try { parsed = JSON.parse(body) } catch { res.writeHead(400).end(); return }
      const call = ++calls
      if (log) appendFileSync(log, `${JSON.stringify({ ...parsed, _auth: req.headers.authorization ?? null })}\n`)
      const text = lastTurnText(parsed.messages ?? [])
      const rule = rules.find((r) => (typeof r.when === 'function' ? r.when(text, parsed, calls) : text.includes(r.when)))
      const reply = rule ? (typeof rule.reply === 'function' ? rule.reply(text, parsed, calls) : rule.reply) : { text: `ack: ${text.slice(0, 200)}` }
      const respond = () => {
        if (res.destroyed || res.writableEnded) return
        const id = `chatcmpl-${call}`
        if (reply.error) {
          const status = reply.error.status ?? 500
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: {
            message: reply.error.message ?? `scripted HTTP ${status}`,
            type: reply.error.type ?? 'server_error',
            code: reply.error.code ?? 'internal_server_error',
            metadata: reply.error.metadata,
          } }))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write(chunk(id, { role: 'assistant', content: '' }))
        if (reply.tool) {
          res.write(chunk(id, {
            tool_calls: [{ index: 0, id: `call_${call}`, type: 'function', function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) } }],
          }))
        }
        if (reply.streamClose) {
          if (reply.text) res.write(chunk(id, { content: reply.text }))
          res.destroy()
          return
        }
        if (reply.tool) {
          res.write(chunk(id, {}, 'tool_calls'))
        } else {
          res.write(chunk(id, { content: reply.text }))
          res.write(chunk(id, {}, 'stop'))
        }
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: 'mock-model', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`)
        res.end('data: [DONE]\n\n')
      }
      // `until` holds the turn open until the test's condition is met.
      const settle = () => {
        if (res.destroyed) return // dsh gave up or was stopped
        if (reply.until()) respond()
        else setTimeout(settle, 50)
      }
      if (reply.until) settle()
      else if (reply.delayMs) setTimeout(respond, reply.delayMs)
      else respond()
    })
  })
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address()
      resolve({ server, url: `http://127.0.0.1:${actual}/v1`, calls: () => calls, close: () => new Promise((r) => server.close(r)) })
    })
  })
}
