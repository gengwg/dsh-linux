import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openInBrowser, opensInBrowser } from '../src/external-link.js'

test('web addresses open in the system browser, http as well as https', () => {
  assert.equal(opensInBrowser('https://example.com/a?b=1'), true)
  assert.equal(opensInBrowser('http://example.com/'), true)
  assert.equal(opensInBrowser('HTTP://EXAMPLE.COM/'), true)
})

test('every other scheme is refused, so a link cannot start a local program', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'ssh://host', 'vscode://file/x', 'data:text/html,x', 'not a url', '']) {
    assert.equal(opensInBrowser(url), false, url)
  }
})

test('the opener rejects a non-web URL without starting the portal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-link-test-'))
  const marker = join(dir, 'called')
  writeFileSync(join(dir, 'busctl'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'called')\n`, { mode: 0o755 })
  try {
    await assert.rejects(openInBrowser('file:///etc/passwd', { env: { ...process.env, PATH: dir } }), /unsupported URL scheme/)
    assert.equal(existsSync(marker), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
