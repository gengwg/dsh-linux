// Cursor CLI discovery and account status. Cursor owns its credentials; this
// module only executes its public status command and never reads token fields.
import { execFile } from 'node:child_process'
import { accessSync, statSync } from 'node:fs'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { userPath } from './host.js'

export const CURSOR_USAGE_URL = 'https://cursor.com/dashboard/spending'

export function findCursorAgent(env = process.env) {
  const home = env.HOME || homedir()
  const dirs = [...new Set(userPath(env.PATH, home).split(':').filter(Boolean))]
  for (const dir of dirs) {
    const candidate = join(dir, 'cursor-agent')
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return undefined
}

export function cursorHostEnv(env, enabled) {
  return { DSH_LINUX_CURSOR_AGENT: enabled === true ? (findCursorAgent(env) ?? '') : '' }
}

function runProcess(executable, args, options) {
  return new Promise((resolve) => {
    execFile(executable, args, { ...options, encoding: 'utf8', maxBuffer: 16_384 }, (error, stdout, stderr) => {
      resolve({
        code: typeof error?.code === 'number' ? error.code : (error ? 1 : 0),
        stdout,
        stderr: error && !stderr ? error.message : stderr,
      })
    })
  })
}

function detail(value, fallback) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
  return text || fallback
}

export async function readCursorStatus({ env = process.env, enabled = false, run = runProcess }) {
  const executable = findCursorAgent(env)
  if (!executable) return { found: false, enabled, authenticated: null, message: 'Cursor CLI not found' }
  try {
    const result = await run(executable, ['status', '--format', 'json'], { timeout: 5000, maxBuffer: 16_384 })
    if (result.code !== 0) {
      return { found: true, enabled, authenticated: null, message: detail(result.stderr || result.stdout, `Cursor status exited ${result.code}`) }
    }
    try {
      const parsed = JSON.parse(result.stdout)
      if (typeof parsed.isAuthenticated !== 'boolean') {
        return { found: true, enabled, authenticated: null, message: 'Cursor status did not report authentication' }
      }
      return { found: true, enabled, authenticated: parsed.isAuthenticated, message: parsed.isAuthenticated ? 'Signed in' : 'Signed out' }
    } catch {
      return { found: true, enabled, authenticated: null, message: detail(result.stdout, 'Cursor returned malformed status') }
    }
  } catch (error) {
    return { found: true, enabled, authenticated: null, message: detail(error.message, 'Cursor status failed') }
  }
}
