// Skills of the user's enabled Claude Code plugins. Claude Code loads exactly
// the skill folders a plugin's manifest lists (plus its skills/ folder), while
// skill-filesystem only takes folders of skills, and a plugin folder can hold
// skills its manifest leaves out. So this provider scans the parent folders and
// keeps only the listed skills. Its row sits after skill-filesystem, so a skill
// in ~/.claude/skills wins over a plugin skill with the same name.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'

export const name = 'dsh-linux-claude-plugin-skills'
export const inject = ['skills']

const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined } }
const children = (path) => { try { return readdirSync(path) } catch { return [] } }
const real = (path) => { try { return realpathSync(path) } catch { return resolve(path) } }

/** Skill folders of every enabled, user-scope Claude Code plugin. Project-scope plugins are left out. */
export function pluginSkillDirs(home = process.env.HOME || homedir()) {
  const claude = join(home, '.claude')
  const enabled = readJson(join(claude, 'settings.json'))?.enabledPlugins ?? {}
  const installed = readJson(join(claude, 'plugins/installed_plugins.json'))?.plugins ?? {}
  const dirs = []
  for (const [id, installs] of Object.entries(installed)) {
    if (enabled[id] !== true || !Array.isArray(installs)) continue
    const root = installs.find((i) => i?.scope === 'user')?.installPath
    if (typeof root !== 'string') continue
    const listed = [readJson(join(root, '.claude-plugin/plugin.json'))?.skills ?? []].flat().filter((s) => typeof s === 'string')
    // A listed path is a skill folder or a folder of skills.
    // A path that leaves the plugin folder is ignored, as is anything it would pull in.
    const inside = listed.map((s) => resolve(root, s)).filter((p) => p === resolve(root) || p.startsWith(resolve(root) + sep))
    for (const path of [join(root, 'skills'), ...inside]) {
      if (existsSync(join(path, 'SKILL.md'))) dirs.push(path)
      else for (const entry of children(path)) if (existsSync(join(path, entry, 'SKILL.md'))) dirs.push(join(path, entry))
    }
  }
  return [...new Set(dirs)]
}

class ClaudePluginSkills extends FileSystemSkillProvider {
  constructor(ctx, control, dirs) {
    super(ctx, control, { providerName: 'claude-plugins', includeDefaultRoots: false, customSkillDirs: [...new Set(dirs.map((d) => dirname(d)))] })
    this.keep = new Set(dirs.map(real))
  }

  async list(options) {
    const found = await super.list(options)
    const only = (candidates) => candidates.filter((c) => this.keep.has(real(c.locator.directory)))
    return Array.isArray(found) ? only(found) : { ...found, candidates: only(found.candidates) }
  }
}

export function apply(ctx) {
  const dirs = pluginSkillDirs()
  if (dirs.length === 0) return
  let provider
  ctx.skills.registerProvider((control) => (provider = new ClaudePluginSkills(ctx, control, dirs)))
  ctx.effect(function* () { yield async () => { await provider?.dispose() } }, 'claude-plugin-skills watcher')
}
