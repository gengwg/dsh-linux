import { readdirSync, unwatchFile, watch, watchFile } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { isSkillName } from '@deepseek-ai/dsh-skill'

export const name = 'dsh-linux-opencode-skills'
export const inject = ['skills']

function boolean(value, fallback) {
  if (value === undefined) return fallback
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1' || /^(true|yes|on)$/i.test(value)) return true
  if (value === 0 || value === '0' || /^(false|no|off)$/i.test(value)) return false
  throw new Error('invocation value must be boolean')
}

async function parseSkill(path, id, bundle, provider, source, rank, logger) {
  if (!isSkillName(id)) {
    logger.warn(`OpenCode skill ${path} ignored: invalid skill ID "${id}"`)
    return undefined
  }
  let raw
  try { raw = await readFile(path, 'utf8') } catch { return undefined }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!match) {
    logger.warn(`OpenCode skill ${path} ignored: missing YAML frontmatter`)
    return undefined
  }
  let data
  try { data = parseYaml(match[1]) ?? {} } catch (error) {
    logger.warn(`OpenCode skill ${path} ignored: ${error.message}`)
    return undefined
  }
  const description = typeof data.description === 'string' ? data.description.trim() : ''
  if (!description) {
    logger.warn(`OpenCode skill ${path} ignored: DSH requires a nonempty description`)
    return undefined
  }
  const directory = dirname(path)
  const locator = { path, directory }
  const metadata = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata) ? data.metadata : undefined
  let invocation
  try {
    invocation = {
      modelInvocable: boolean(metadata?.['opencode/autoinvoke'], !boolean(data['disable-model-invocation'], false)),
      userInvocable: !boolean(data['user-invocable'], false),
    }
  } catch (error) {
    logger.warn(`OpenCode skill ${path} ignored: ${error.message}`)
    return undefined
  }
  return {
    name: id, description,
    ...typeof data.whenToUse === 'string' && data.whenToUse ? { whenToUse: data.whenToUse } : {},
    invocation, provider, source, rank, locator,
    ...bundle ? { resourceBase: { kind: 'directory', path: directory } } : {},
    path,
    ...metadata ? { metadata } : {},
    content: raw.slice(match[0].length).trim(),
  }
}

/** Scan local OpenCode roots without copying or rewriting their skills. */
export async function discoverSkills(roots, { logger = console, provider = 'opencode' } = {}) {
  const candidates = []
  for (const root of roots) {
    const source = root.source ?? 'custom'
    const seen = new Set()
    const add = async (path, id, bundle) => {
      if (seen.has(id)) return
      const parsed = await parseSkill(path, id, bundle, provider, source, root.rank, logger)
      if (!parsed) return
      seen.add(id)
      candidates.push(parsed)
    }
    const walk = async (dir, depth) => {
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') logger.warn(`OpenCode skill root ${dir} skipped: ${error.message}`)
        return
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const path = join(dir, entry.name)
        if (depth === 0 && entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'SKILL.md') await add(path, basename(entry.name, '.md'), false)
        if (!entry.isDirectory() || depth >= 6) continue
        const skillFile = join(path, 'SKILL.md')
        try {
          const stat = await readdir(path)
          if (stat.includes('SKILL.md')) {
            await add(skillFile, entry.name, true)
            continue
          }
        } catch { continue }
        await walk(path, depth + 1)
      }
    }
    await walk(root.path, 0)
  }
  return candidates
}

export class OpenCodeSkillProvider {
  constructor(ctx, control, { env = process.env } = {}) {
    this.name = 'opencode'
    this.ctx = ctx
    this.control = control
    this.env = env
    this.watchers = new Map()
    this.missing = new Set()
    this.disposed = false
    control.signal?.addEventListener('abort', () => { void this.dispose() }, { once: true })
  }

  roots(cwd) {
    const home = this.env.HOME || homedir()
    const global = { path: join(this.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode', 'skills'), rank: 250 }
    const roots = [global]
    let current = resolve(cwd)
    let rank = 150
    while (true) {
      roots.push({ path: join(current, '.opencode', 'skills'), rank: rank++ })
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
    return roots
  }

  watch(root) {
    const onChange = () => {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => { if (!this.disposed) this.control.invalidate() }, 25)
    }
    const add = (dir, depth) => {
      if (this.watchers.has(dir) || depth > 6) return true
      try {
        const watcher = watch(dir, { persistent: false }, onChange)
        this.watchers.set(dir, watcher)
        for (const entry of requireEntries(dir)) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') add(join(dir, entry.name), depth + 1)
        }
        return true
      } catch { return false }
    }
    if (add(root, 0) || this.missing.has(root)) return
    this.missing.add(root)
    watchFile(root, { persistent: false, interval: 250 }, (current) => {
      if (!current.isDirectory()) return
      unwatchFile(root)
      this.missing.delete(root)
      onChange()
    })
  }

  async list(options) {
    options.signal?.throwIfAborted()
    const roots = this.roots(options.cwd)
    for (const root of roots) this.watch(root.path)
    return discoverSkills(roots, { logger: this.ctx.logger, provider: this.name })
  }

  async get(candidate, options) {
    options.signal?.throwIfAborted()
    return parseSkill(candidate.locator.path, candidate.name, candidate.resourceBase !== undefined, this.name, candidate.source, candidate.rank, this.ctx.logger)
  }

  async dispose() {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.timer)
    for (const watcher of this.watchers.values()) watcher.close()
    for (const root of this.missing) unwatchFile(root)
    this.missing.clear()
    this.watchers.clear()
  }
}

function requireEntries(dir) {
  try { return readdirSync(dir, { withFileTypes: true }) } catch { return [] }
}

export function apply(ctx) {
  let provider
  ctx.skills.registerProvider((control) => (provider = new OpenCodeSkillProvider(ctx, control)))
  ctx.effect(() => async () => { await provider?.dispose() }, 'dsh-linux OpenCode skill watcher')
}
