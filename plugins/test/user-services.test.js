import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandFor, run } from '../src/user-services.js'

test('each action maps to one fixed read command', () => {
  assert.deepEqual(commandFor({ action: 'timers' }), ['systemctl', ['--user', 'list-timers', '--all', '--no-pager']])
  assert.deepEqual(commandFor({ action: 'status', unit: 'backup.service', lines: 20 }), ['systemctl', ['--user', 'status', '--lines=20', '--no-pager', '--', 'backup.service']])
  assert.deepEqual(commandFor({ action: 'journal', unit: 'watch@bastion.timer', lines: 9999 }), ['journalctl', ['--user', '--unit=watch@bastion.timer', '--lines=500', '--no-pager', '--output=short-iso']])
  for (const action of ['list', 'failed']) assert.equal(commandFor({ action })[1][0], '--user')
})

test('anything outside the read set is refused', () => {
  for (const action of ['start', 'stop', 'restart', 'enable', 'edit', 'kill', undefined]) {
    assert.throws(() => commandFor({ action, unit: 'a.service' }), /action must be/)
  }
  for (const unit of [undefined, '', '--now', '-x', 'a b.service', 'a;rm -rf ~', '$(id)', 'a\nb', 'x'.repeat(256)]) {
    assert.throws(() => commandFor({ action: 'status', unit }), /unit must be/, String(unit))
    assert.throws(() => commandFor({ action: 'journal', unit }), /unit must be/, String(unit))
  }
})

test('runs without a shell, keeps a non-zero exit as an answer, and caps output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'user-services-'))
  try {
    const log = join(dir, 'argv.json')
    writeFileSync(join(dir, 'systemctl'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)))\nprocess.stdout.write('x'.repeat(50))\nprocess.exit(3)\n`)
    chmodSync(join(dir, 'systemctl'), 0o755)
    const [command, args] = commandFor({ action: 'status', unit: 'a.service' })
    const result = await run(command, args, { timeoutMs: 5000, maxChars: 10, env: { ...process.env, PATH: dir } })
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), args)
    assert.equal(result.exitCode, 3)
    assert.match(result.output, /^x{10}\n… \(40 more characters cut\)$/)
    const missing = await run('systemctl', ['--user'], { timeoutMs: 5000, maxChars: 1000, env: { PATH: join(dir, 'none') } })
    assert.equal(missing.exitCode, 1)
    assert.match(missing.output, /ENOENT/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
