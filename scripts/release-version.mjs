import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/

function parseVersion(version) {
  const match = versionPattern.exec(version)
  if (!match) throw new Error(`invalid version: ${version}`)
  return match
}

function readJson(root, path) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'))
}

function writeJson(root, path, value) {
  const file = join(root, path)
  const previous = readFileSync(file, 'utf8')
  const indent = previous.match(/^[ \t]+/m)?.[0] ?? '  '
  writeFileSync(file, `${JSON.stringify(value, null, indent)}\n`)
}

export function nextVersion(version) {
  const match = parseVersion(version)
  if (match[4] !== undefined) return `${match[1]}.${match[2]}.${match[3]}-beta.${Number(match[4]) + 1}`
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`
}

export function assertVersion(root, version) {
  parseVersion(version)
  const expected = {
    'shell/package.json': (json) => json.version,
    'shell/package-lock.json': (json) => json.version,
    'bundle/package.json': (json) => json.version,
    'plugins/package.json': (json) => json.version,
  }
  for (const [path, read] of Object.entries(expected)) {
    const actual = read(readJson(root, path))
    if (actual !== version) throw new Error(`${path} has ${actual}, expected ${version}`)
  }
  const lock = readJson(root, 'shell/package-lock.json')
  if (lock.packages?.['']?.version !== version) throw new Error(`shell/package-lock.json packages[""] has ${lock.packages?.['']?.version}, expected ${version}`)
  return version
}

export function setVersion(root, version) {
  parseVersion(version)
  const updates = ['shell/package.json', 'shell/package-lock.json', 'bundle/package.json', 'plugins/package.json'].map((path) => {
    const value = readJson(root, path)
    value.version = version
    if (path === 'shell/package-lock.json' && value.packages?.['']) value.packages[''].version = version
    return [path, value]
  })
  for (const [path, value] of updates) writeJson(root, path, value)
  return assertVersion(root, version)
}

export function renderNotes({ version, previousTag, subjects }) {
  parseVersion(version)
  const kind = version.includes('-beta.') ? 'Prerelease' : 'Release'
  const changes = subjects.length ? subjects.map((subject) => `- ${subject}`).join('\n') : '- Maintenance release.'
  return `${kind} of DSH for Linux, for Ubuntu 24.04 and 26.04.

## Install

\`\`\`sh
gh release download v${version} -R gengwg/dsh-linux -p '*.deb' -p SHA256SUMS
sha256sum -c SHA256SUMS
sudo apt install ./dsh-linux_${version}_amd64.deb
\`\`\`

Without the GitHub CLI, download the \`.deb\` and \`SHA256SUMS\` from the assets below.

## Changes since ${previousTag}

${changes}
`
}

export function previousTag(root, version) {
  const describe = (ref) => {
    try { return execFileSync('git', ['describe', '--tags', '--abbrev=0', ref], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return undefined }
  }
  return describe(`v${version}^`) ?? describe('HEAD') ?? 'the previous release'
}

function releaseSubjects(root, previousTag) {
  const range = previousTag === 'the previous release' ? [] : [`${previousTag}..HEAD`]
  const subjects = execFileSync('git', ['log', '--first-parent', '--pretty=format:%s', ...range], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  return subjects.filter((subject) => !/^Prepare v\d+\.\d+\.\d+/.test(subject))
}

function run() {
  const [command, argument] = process.argv.slice(2)
  const current = readJson(root, 'shell/package.json').version
  if (command === 'next') {
    console.log(nextVersion(current))
    return
  }
  if (command === 'set') {
    const version = argument ?? nextVersion(current)
    setVersion(root, version)
    console.log(version)
    return
  }
  if (command === 'check') {
    assertVersion(root, argument ?? current)
    return
  }
  if (command === 'notes') {
    const version = argument ?? current
    const previous = previousTag(root, version)
    console.log(renderNotes({ version, previousTag: previous, subjects: releaseSubjects(root, previous) }))
    return
  }
  throw new Error('usage: release-version.mjs next|set [version]|check [version]|notes [version]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { run() } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
