// Voice input captures the microphone in the app window; camera stays denied.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchApp } from '../support/cdp.mjs'
import { BUNDLES, makeHome, skip, appCommand } from '../support/dsh-env.mjs'

test('app: the page may capture the microphone, and camera stays denied', { skip }, async (t) => {
  const h = makeHome({ bundles: BUNDLES })
  h.markSetupDone()
  const env = { ...h.env(), DSH_LINUX_CREDENTIALS_OVERRIDE: 'file' }
  delete env.DISPLAY
  let app
  t.after(async () => { if (app !== undefined) await app.kill() })
  t.after(() => { h.cleanup() })
  // A fake capture device makes Chromium reach the permission handlers on a
  // machine with no microphone, as a headless runner has none.
  app = await launchApp({ env, command: appCommand, args: ['--use-fake-device-for-media-stream'] })
  const page = await app.attach((url) => url.startsWith('http://127.0.0.1'))
  await page.waitFor('location.protocol === "http:" && !!navigator.mediaDevices', { what: 'the dsh page to load' })
  const capture = (constraints) => page.evaluate(`navigator.mediaDevices.getUserMedia(${JSON.stringify(constraints)})
    .then((stream) => { stream.getTracks().forEach((track) => track.stop()); return 'granted' }, (error) => error.name)`)

  assert.equal(await capture({ audio: true }), 'granted', 'the app page may capture the microphone')
  assert.equal(await capture({ video: true }), 'NotAllowedError', 'camera capture stays denied')
})
