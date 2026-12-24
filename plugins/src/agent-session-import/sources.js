import { homedir } from 'node:os'
import { listClaudeSessions, readClaudeSession } from './claude-code.js'
import { listCodexSessions, readCodexSession } from './codex.js'
import { listOpenCodeSessions, readOpenCodeSession } from './opencode.js'

const errorText = (error) => error instanceof Error ? error.message : String(error)
const homeOf = (env) => env.HOME || homedir()

/** Sources fail independently so one unavailable tool does not hide the other. */
export async function discoverSessions({ env = process.env, limit = 50, exec } = {}) {
  const sessions = []
  const errors = []
  try {
    sessions.push(...await listClaudeSessions({ home: homeOf(env), configDir: env.CLAUDE_CONFIG_DIR, limit }))
  } catch (error) {
    errors.push({ source: 'claude-code', error: errorText(error) })
  }
  try {
    sessions.push(...await listOpenCodeSessions({ env, limit, exec }))
  } catch (error) {
    errors.push({ source: 'opencode', error: errorText(error) })
  }
  try {
    sessions.push(...await listCodexSessions({ home: homeOf(env), configDir: env.CODEX_HOME, limit }))
  } catch (error) {
    errors.push({ source: 'codex', error: errorText(error) })
  }
  return { sessions: sessions.sort((a, b) => b.updatedAt - a.updatedAt), errors }
}

/** Resolve only IDs returned by discovery, fresh unless the caller just ran it; renderers never supply file paths. */
export async function resolveSelections({ env = process.env, selections, exec, discovered } = {}) {
  if (!Array.isArray(selections)) throw new Error('session selections must be an array')
  if (selections.length === 0) return []
  if (selections.length > 100) throw new Error('select at most 100 sessions')
  const wanted = new Set()
  for (const selection of selections) {
    if (!selection || typeof selection.source !== 'string' || typeof selection.id !== 'string' || !selection.source || !selection.id || selection.id.length > 200) throw new Error('invalid session selection')
    const key = `${selection.source}\0${selection.id}`
    if (wanted.has(key)) throw new Error(`duplicate selection: ${selection.id}`)
    wanted.add(key)
  }
  const { sessions } = discovered ?? await discoverSessions({ env, exec })
  const byKey = new Map(sessions.map((session) => [`${session.source}\0${session.id}`, session]))
  return selections.map((selection) => {
    const found = byKey.get(`${selection.source}\0${selection.id}`)
    if (!found) throw new Error(`selected session is no longer available: ${selection.id}`)
    return found
  })
}

export async function loadConversation({ env = process.env, selection, exec } = {}) {
  if (selection.source === 'claude-code') return readClaudeSession({ home: homeOf(env), configDir: env.CLAUDE_CONFIG_DIR, id: selection.id })
  if (selection.source === 'opencode') return readOpenCodeSession({ env, id: selection.id, exec })
  if (selection.source === 'codex') return readCodexSession({ home: homeOf(env), configDir: env.CODEX_HOME, id: selection.id })
  throw new Error(`unsupported session source: ${selection.source}`)
}
