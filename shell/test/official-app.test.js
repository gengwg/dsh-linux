// scripts/official-app.sh against a stand-in download server and AppImage, in a
// folder of its own: nothing here needs root or the network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const script = resolve(import.meta.dirname, '../../scripts/official-app.sh')
const APP_IMAGE = `#!/bin/sh
[ "$1" = --appimage-extract ] || exit 1
mkdir -p squashfs-root && echo app > squashfs-root/deepseek-harness && chmod 777 squashfs-root/deepseek-harness
`

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'official-app-')), root = join(dir, 'root'), bin = join(dir, 'bin'), cache = join(dir, 'cache')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const path of [root, bin, cache]) mkdirSync(path)
  writeFileSync(join(dir, 'app'), APP_IMAGE)
  writeFileSync(join(bin, 'curl'), `#!/bin/sh
case "$*" in *stable-linux.yml*) cat "${dir}/feed" ;; *) while [ "$1" != -o ]; do shift; done; cp "${dir}/app" "$2" ;; esac
`, { mode: 0o755 })
  const publish = (version, { url = 'https://download.deepseek.com/app.AppImage', sha512 = createHash('sha512').update(APP_IMAGE).digest('base64') } = {}) =>
    writeFileSync(join(dir, 'feed'), `version: ${version}\nfiles:\n  - url: >-\n      ${url}\n    sha512: >-\n      other==\npath: >-\n  ${url}\nsha512: >-\n  ${sha512}\n`)
  const run = (command) => {
    const { status, stdout, stderr } = spawnSync(script, [command], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, XDG_CACHE_HOME: cache, XDG_DATA_HOME: join(dir, 'share'), OFFICIAL_APP_TEST_ROOT: root } })
    return { status, output: stdout + stderr }
  }
  return { publish, run, cache, app: join(root, 'opt/deepseek-harness-official'), profile: join(root, 'etc/apparmor.d/deepseek-harness-official'), entry: join(dir, 'share/applications/deepseek-harness-official.desktop') }
}
const skip = process.arch === 'x64' ? false : 'the official app is x86_64 only'

test('installs the verified release, starts it without --no-sandbox, and removes all of it', { skip }, (t) => {
  const s = setup(t)
  s.publish('0.4.0')
  const { status, output } = s.run('install')
  assert.equal(status, 0, output)
  assert.equal(statSync(join(s.app, 'deepseek-harness')).mode & 0o777, 0o755, 'only its owner may change the program')
  assert.match(readFileSync(s.profile, 'utf8'), /"\/opt\/deepseek-harness-official\/deepseek-harness" flags=\(unconfined\) \{\n  userns,/)
  assert.match(readFileSync(s.entry, 'utf8'), /^Exec=\S+\/deepseek-harness$/m)
  assert.deepEqual(readdirSync(s.cache), [], 'the download is cleaned up')
  assert.match(s.run('install').output, /already installed/)
  assert.equal(s.run('uninstall').status, 0)
  for (const path of [s.app, s.profile, s.entry]) assert.equal(existsSync(path), false, path)
})

test('an update replaces the installed version', { skip }, (t) => {
  const s = setup(t)
  s.publish('0.4.0'); s.run('install'); writeFileSync(join(s.app, 'old-file'), '')
  s.publish('0.4.1')
  assert.match(s.run('status').output, /installed: 0\.4\.0\nnewest: +0\.4\.1/)
  assert.equal(s.run('install').status, 0)
  assert.match(s.run('status').output, /installed: 0\.4\.1/)
  assert.equal(existsSync(join(s.app, 'old-file')), false)
})

test('a bad checksum, address or version leaves the installed app alone', { skip }, (t) => {
  const s = setup(t)
  s.publish('0.4.0'); s.run('install')
  for (const [version, change, message] of [['0.4.1', { sha512: 'AAAA==' }, /does not match/], ['0.4.1', { url: 'https://example.com/x' }, /somewhere else/], ['$(id)', {}, /no usable version/]]) {
    s.publish(version, change)
    const { status, output } = s.run('install')
    assert.equal(status, 1); assert.match(output, message)
  }
  assert.equal(readFileSync(join(s.app, '.version'), 'utf8'), '0.4.0\n')
  assert.deepEqual(readdirSync(s.cache), [])
})
