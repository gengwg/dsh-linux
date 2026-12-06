import { test } from 'node:test'
import assert from 'node:assert/strict'
import { opensInBrowser } from '../src/external-link.js'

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
