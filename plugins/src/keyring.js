// A dsh credentials provider backed by the desktop Secret Service (GNOME
// Keyring, KWallet) through libsecret's `secret-tool`. Keys and connector
// grants then live encrypted in the user's keyring instead of a plaintext file
// that sync tools and backups copy around. The bundle mounts this provider only
// when a Secret Service answers; otherwise dsh's own file store stays in place.
import { execFile, spawnSync } from 'node:child_process'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CredentialProvider, parseCredentialKey } from '@deepseek-ai/dsh-credentials'

const APP = 'dsh-linux'

/** True when a Secret Service is reachable; used by the bundle to pick a provider. */
export function keyringAvailable(bin = 'secret-tool') {
  const r = spawnSync(bin, ['search', 'app', `${APP}-probe`], { timeout: 5000, stdio: 'ignore' })
  return r.status === 0
}

export function maskCredential(value) {
  const chars = Array.from(value)
  if (chars.length < 16) return '•'.repeat(chars.length)
  return `${chars.slice(0, 4).join('')}${'•'.repeat(chars.length - 8)}${chars.slice(-4).join('')}`
}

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
    await this.run(['clear', ...this.attrs(kind, name)])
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

function validRecord(record) {
  if (!record || typeof record !== 'object') return false
  if (record.kind === 'grant') return 'payload' in record
  if (record.kind === 'api-key') return record.key === undefined || (typeof record.key === 'string' && record.key.length > 0)
  return false
}

export class KeyringCredentialProvider extends CredentialProvider {
  static Config = z.object({
    bin: z.string().default('secret-tool').description('The libsecret command-line tool.'),
  })

  constructor(ctx, config) {
    super(ctx)
    this.config = config
    this.store = new SecretTool({ bin: config.bin })
    this.locks = new Map()
  }

  async* [Service.init]() {
    if (!keyringAvailable(this.config.bin)) {
      throw new Error('dsh-linux keyring: no Secret Service is reachable; the bundle should have selected the file store')
    }
  }

  // Serialize writes per name so concurrent modifyRecord calls see each other.
  serialize(name, fn) {
    const prev = this.locks.get(name) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.locks.set(name, next.catch(() => {}))
    return next
  }

  async resolve(ref) {
    const stored = await this.store.lookup('ref', ref)
    if (stored) return { value: stored, source: 'keyring' }
    const env = process.env[ref]
    return env ? { value: env, source: 'env' } : undefined
  }

  async describe(ref) {
    const stored = await this.store.lookup('ref', ref)
    if (stored) return { configured: true, source: 'keyring', writable: true, masked: maskCredential(stored) }
    if (process.env[ref]) return { configured: true, source: 'env', writable: true }
    return { configured: false, writable: true }
  }

  async set(ref, value) {
    if (typeof value !== 'string' || value.length === 0) throw new TypeError('an empty credential cannot be stored; remove it instead')
    await this.serialize(`ref:${ref}`, () => this.store.store('ref', ref, value))
    this.notifyUpdated(ref)
  }

  async unset(ref) {
    await this.serialize(`ref:${ref}`, () => this.store.clear('ref', ref))
    this.notifyUpdated(ref)
  }

  async readRecord(key) {
    const raw = await this.store.lookup('record', key)
    if (raw === undefined) return undefined
    try {
      const record = JSON.parse(raw)
      return validRecord(record) ? record : undefined
    } catch {
      this.ctx.logger.warn('dsh-linux keyring: record %s is not valid JSON; ignoring it', key)
      return undefined
    }
  }

  async describeRecord(key) {
    const record = await this.readRecord(key)
    return record ? { configured: true, kind: record.kind, writable: true } : { configured: false, writable: true }
  }

  async listRecords() {
    const out = []
    for (const name of await this.store.names('record')) {
      let key
      try { key = parseCredentialKey(name) } catch { continue }
      const record = await this.readRecord(key)
      if (record) out.push({ key, kind: record.kind })
    }
    return out
  }

  async modifyRecord(key, mutate) {
    const result = await this.serialize(`record:${key}`, async () => {
      const current = await this.readRecord(key)
      const next = await mutate(current)
      if (next === undefined) return { changed: false, value: current }
      if (!validRecord(next)) throw new TypeError(`credential record ${key} is malformed`)
      const text = JSON.stringify(next)
      if (JSON.stringify(JSON.parse(text)) !== text) throw new TypeError(`credential record ${key} does not survive a JSON round trip`)
      await this.store.store('record', key, text)
      return { changed: true, value: next }
    })
    if (result.changed) this.notifyRecordUpdated(key)
    return result.value
  }

  async deleteRecord(key) {
    await this.serialize(`record:${key}`, () => this.store.clear('record', key))
    this.notifyRecordUpdated(key)
  }
}

export default KeyringCredentialProvider
