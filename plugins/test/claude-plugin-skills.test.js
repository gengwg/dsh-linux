import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginSkillDirs } from '../src/claude-plugin-skills.js'

function skill(dir) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: x\ndescription: x\n---\n`)
}

test('enabled user-scope plugins only, and only the skills their manifest lists', () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-plugins-'))
  try {
    const root = (name) => join(home, '.claude/plugins/cache/m', name)
    // Manifest lists one skill folder and one folder of skills; a sibling is left out.
    mkdirSync(join(root('a'), '.claude-plugin'), { recursive: true })
    writeFileSync(join(root('a'), '.claude-plugin/plugin.json'), JSON.stringify({ skills: ['./one', './group'] }))
    for (const d of ['one', 'unlisted', 'group/g1', 'group/g2', 'skills/default']) skill(join(root('a'), d))
    // A single string is accepted too.
    mkdirSync(join(root('b'), '.claude-plugin'), { recursive: true })
    writeFileSync(join(root('b'), '.claude-plugin/plugin.json'), JSON.stringify({ skills: './solo' }))
    skill(join(root('b'), 'solo'))
    for (const name of ['off', 'project', 'nomanifest']) skill(join(root(name), 'skills/s'))
    const user = (p) => [{ scope: 'user', installPath: p }]
    writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'a@m': user(root('a')), 'b@m': user(root('b')), 'off@m': user(root('off')), 'nomanifest@m': user(root('nomanifest')),
      'project@m': [{ scope: 'project', projectPath: '/x', installPath: root('project') }],
      'gone@m': user(join(home, 'missing')),
    } }))
    writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: {
      'a@m': true, 'b@m': true, 'off@m': false, 'project@m': true, 'nomanifest@m': true, 'gone@m': true,
    } }))
    // A manifest path outside the plugin is ignored.
    mkdirSync(join(root('c'), '.claude-plugin'), { recursive: true })
    writeFileSync(join(root('c'), '.claude-plugin/plugin.json'), JSON.stringify({ skills: ['../a/unlisted', '/etc', './'] }))
    skill(join(root('c'), 'own'))
    const installed = JSON.parse(readFileSync(join(home, '.claude/plugins/installed_plugins.json'), 'utf8'))
    installed.plugins['c@m'] = user(root('c'))
    writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify(installed))
    const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'))
    settings.enabledPlugins['c@m'] = true
    writeFileSync(join(home, '.claude/settings.json'), JSON.stringify(settings))
    const rel = pluginSkillDirs(home).map((d) => d.slice(join(home, '.claude/plugins/cache/m/').length)).sort()
    assert.deepEqual(rel, ['a/group/g1', 'a/group/g2', 'a/one', 'a/skills/default', 'b/solo', 'c/own', 'nomanifest/skills/s'])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('no Claude Code, or unreadable files: no skills, no error', () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-plugins-'))
  try {
    assert.deepEqual(pluginSkillDirs(home), [])
    mkdirSync(join(home, '.claude/plugins'), { recursive: true })
    writeFileSync(join(home, '.claude/settings.json'), '{not json')
    writeFileSync(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'a@m': 'oops' } }))
    assert.deepEqual(pluginSkillDirs(home), [])
  } finally { rmSync(home, { recursive: true, force: true }) }
})
