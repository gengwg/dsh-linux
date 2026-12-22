// The keyring's secret-tool protocol, with no dependency beyond Node, so code
// outside the app (pipeline/live-check.mjs) reads stored keys the same way.
import { execFile } from 'node:child_process'

export const APP = 'dsh-linux'

/** Thin async wrapper over secret-tool. Values travel over stdin/stdout only, never argv. */
export class SecretTool {
  constructor({ bin = 'secret-tool', collectionApp = APP } = {}) {
    this.bin = bin
    this.app = collectionApp
  }

  run(args, input) {
    return new Promise((resolve, reject) => {
      const child = execFile(this.bin, args, { timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') reject(new Error(`secret-tool failed: ${stderr || error.message}`))
        else resolve({ code: error ? error.code : 0, stdout, stderr })
      })
      // execFile reports the child's exit; EPIPE only means it stopped reading first.
      child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') reject(error) })
      child.stdin.end(input ?? '')
    })
  }

  attrs(kind, name) { return ['app', this.app, 'kind', kind, 'name', name] }

  // Exit 1 with no output is "no such item"; anything else (locked keyring,
  // dismissed prompt, no service) is an error, not a missing key.
  async lookup(kind, name) {
    const r = await this.run(['lookup', ...this.attrs(kind, name)])
    if (r.code === 0) return r.stdout
    if (r.code === 1 && !r.stderr.trim()) return undefined
    throw new Error(`keyring lookup of ${kind} ${name} failed: ${r.stderr.trim() || `exit ${r.code}`}`)
  }

  async store(kind, name, value) {
    const r = await this.run(['store', `--label=dsh ${kind} ${name}`, ...this.attrs(kind, name)], value)
    if (r.code !== 0) throw new Error(`secret-tool could not store ${kind} ${name}: ${r.stderr.trim()}`)
  }

  async clear(kind, name) {
    const r = await this.run(['clear', ...this.attrs(kind, name)])
    if (r.code === 0 || (r.code === 1 && !r.stderr.trim())) return
    throw new Error(`keyring clear of ${kind} ${name} failed: ${r.stderr.trim() || `exit ${r.code}`}`)
  }

  /** Names of every item of one kind. The secret values in the output are discarded. */
  async names(kind) {
    const r = await this.run(['search', '--all', 'app', this.app, 'kind', kind])
    if (r.code !== 0) return []
    const out = []
    for (const line of `${r.stdout}\n${r.stderr}`.split('\n')) {
      const m = /^attribute\.name = (.+)$/.exec(line.trim())
      if (m) out.push(m[1])
    }
    return [...new Set(out)]
  }
}
