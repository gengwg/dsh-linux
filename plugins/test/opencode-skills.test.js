import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverSkills, OpenCodeSkillProvider } from '../src/opencode-skills.js'

function home(t) {
  const value = mkdtempSync(join(tmpdir(), 'opencode-skills-'))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}
function skill(root, relative, { name = 'Display Name', description = 'A useful skill', body = 'skill body', extra = '' } = {}) {
  const path = join(root, relative)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `---\nname: ${name}\n${description == null ? '' : `description: ${description}\n`}${extra}---\n${body}\n`)
  return path
}
const logger = { warnings: [], warn(message) { this.warnings.push(message) } }

test('scanner handles flat, direct and grouped skills with path IDs and bounded traversal', async (t) => {
  const root = home(t)
  skill(root, 'review.md', { name: 'Human Readable Review' })
  skill(root, 'git-release/SKILL.md', { name: 'Release Display' })
  skill(root, 'teams/release/SKILL.md', { name: 'Nested Release', extra: 'disable-model-invocation: false\nmetadata:\n  opencode/autoinvoke: false\n' })
  skill(root, 'other/git-release/SKILL.md', { body: 'duplicate loses' })
  skill(root, 'a/b/c/d/e/f/SKILL.md', { body: 'depth six' })
  skill(root, 'a/b/c/d/e/f/g/SKILL.md', { body: 'depth seven' })
  skill(root, '.hidden/secret/SKILL.md')
  skill(root, 'node_modules/pkg/SKILL.md')
  skill(root, 'stop/SKILL.md', { body: 'winner' })
  skill(root, 'stop/nested/SKILL.md', { body: 'must not be found' })
  skill(root, 'bad/SKILL.md', { description: null })
  skill(root, 'Invalid Name/SKILL.md')
  const found = await discoverSkills([{ path: root, rank: 250 }], { logger })
  const byName = new Map(found.map((candidate) => [candidate.name, candidate]))
  assert.deepEqual([...byName.keys()].sort(), ['f', 'git-release', 'release', 'review', 'stop'])
  assert.equal(byName.get('review').locator.path, join(root, 'review.md'))
  assert.equal(byName.get('review').resourceBase, undefined)
  assert.equal(byName.get('release').invocation.modelInvocable, false)
  assert.equal(byName.get('release').invocation.userInvocable, true)
  assert.equal(byName.get('git-release').locator.path, join(root, 'git-release/SKILL.md'))
  assert.equal(byName.get('f').locator.path, join(root, 'a/b/c/d/e/f/SKILL.md'))
  assert.equal(byName.get('stop').locator.path, join(root, 'stop/SKILL.md'))
  assert.ok(logger.warnings.some((line) => line.includes('description')))
  assert.ok(logger.warnings.some((line) => line.includes('invalid skill ID')))
})

test('explicit user-invocable values follow DSH semantics and missing defaults to invocable', async (t) => {
  const root = home(t)
  skill(root, 'hidden/SKILL.md', { extra: 'user-invocable: false\n' })
  skill(root, 'shown/SKILL.md', { extra: 'user-invocable: true\n' })
  skill(root, 'defaulted/SKILL.md')
  const found = await discoverSkills([{ path: root, rank: 250 }], { logger })
  const byName = new Map(found.map((candidate) => [candidate.name, candidate.invocation.userInvocable]))
  assert.deepEqual(byName, new Map([
    ['defaulted', true],
    ['hidden', false],
    ['shown', true],
  ]))
})

test('provider ranks nearest project roots above ancestors and globals and reloads bodies', async (t) => {
  const h = home(t)
  const project = join(h, 'project')
  const cwd = join(project, 'nested')
  skill(join(h, '.config/opencode/skills'), 'review.md', { body: 'global body' })
  skill(join(project, '.opencode/skills'), 'review.md', { body: 'project body' })
  skill(join(cwd, '.opencode/skills'), 'review.md', { body: 'nearest body' })
  const control = { invalidate() {}, signal: new AbortController().signal }
  const provider = new OpenCodeSkillProvider({ logger }, control, { env: { HOME: h, XDG_CONFIG_HOME: join(h, '.config') } })
  const found = await provider.list({ cwd, signal: control.signal })
  const ranks = found.filter((candidate) => candidate.name === 'review').map((candidate) => candidate.rank).sort((a, b) => a - b)
  assert.deepEqual(ranks, [150, 151, 250])
  const nearest = found.find((candidate) => candidate.rank === 150)
  assert.equal((await provider.get(nearest, { signal: control.signal })).content, 'nearest body')
  skill(join(cwd, '.opencode/skills'), 'review.md', { body: 'edited body' })
  assert.equal((await provider.get(nearest, { signal: control.signal })).content, 'edited body')
  await provider.dispose()
})

test('creating a previously missing skill root invalidates the catalog', async (t) => {
  const h = home(t)
  let invalidated = 0
  const control = { invalidate() { invalidated++ }, signal: new AbortController().signal }
  const provider = new OpenCodeSkillProvider({ logger }, control, { env: { HOME: h, XDG_CONFIG_HOME: join(h, '.config') } })
  await provider.list({ cwd: h, signal: control.signal })
  skill(join(h, '.config/opencode/skills'), 'new/SKILL.md')
  const deadline = Date.now() + 1_500
  while (invalidated === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(invalidated > 0, 'creating the root did not invalidate the catalog')
  await provider.dispose()
})

test('watchers invalidate on changes and stop after dispose', async (t) => {
  const h = home(t)
  const root = join(h, '.config/opencode/skills')
  skill(root, 'first/SKILL.md')
  let invalidated = 0
  const control = { invalidate() { invalidated++ }, signal: new AbortController().signal }
  const provider = new OpenCodeSkillProvider({ logger }, control, { env: { HOME: h, XDG_CONFIG_HOME: join(h, '.config') } })
  await provider.list({ cwd: h, signal: control.signal })
  skill(root, 'second/SKILL.md')
  const deadline = Date.now() + 1_500
  while (invalidated === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(invalidated > 0, 'skill change did not invalidate the catalog')
  await provider.dispose()
  const before = invalidated
  skill(root, 'third/SKILL.md')
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(invalidated, before)
})
