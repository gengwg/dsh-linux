// Runs against a real GNOME Keyring in a private D-Bus session, so it never
// touches the user's own keyring. Skips when the tools are not installed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const have = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0
const inSession = process.env.DSH_LINUX_KEYRING_SESSION === '1'

test('keyring provider round-trips refs and records', { skip: !have('secret-tool') || !have('dbus-run-session') || !have('gnome-keyring-daemon') }, () => {
  if (!inSession) {
    // A private HOME and data dir, so the test daemon can never open or rewrite
    // the user's real keyring files; no display, so no unlock prompt appears.
    const home = mkdtempSync(join(tmpdir(), 'keyring-'))
    const env = { ...process.env, DSH_LINUX_KEYRING_SESSION: '1', HOME: home, XDG_DATA_HOME: join(home, 'data'), XDG_RUNTIME_DIR: home }
    // A plaintext, unlocked "login" collection: what an empty-password keyring
    // looks like on disk, so storing never needs an unlock prompt.
    const keyrings = join(home, 'data', 'keyrings')
    mkdirSync(keyrings, { recursive: true })
    writeFileSync(join(keyrings, 'login.keyring'), '[keyring]\ndisplay-name=Login\nctime=0\nmtime=0\nlock-on-idle=false\nlock-after=false\n')
    writeFileSync(join(keyrings, 'default'), 'login')
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'NODE_TEST_CONTEXT', 'GNOME_KEYRING_CONTROL']) delete env[k]
    const r = spawnSync('dbus-run-session', ['--', 'sh', '-c',
      'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1; exec node --test --test-reporter=tap test/keyring.inner.js'],
    { env, encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname })
    rmSync(home, { recursive: true, force: true })
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
    assert.match(r.stdout, /# pass 3/)
  }
})
