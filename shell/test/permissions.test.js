import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lockDownSession } from '../src/permissions.js'

const APP_ORIGIN = 'http://127.0.0.1:43123'

function makeSession(initialOrigin = APP_ORIGIN) {
  let appOrigin = initialOrigin
  const handlers = {}
  lockDownSession({
    setPermissionRequestHandler: (handler) => { handlers.request = handler },
    setPermissionCheckHandler: (handler) => { handlers.check = handler },
  }, () => appOrigin)
  return {
    setOrigin: (origin) => { appOrigin = origin },
    request: (permission, details = {}) => {
      let granted
      handlers.request({}, permission, (value) => { granted = value }, details)
      return granted
    },
    check: (permission, requestingOrigin = `${APP_ORIGIN}/`, details = {}) => handlers.check({}, permission, requestingOrigin, details),
  }
}

test('the locked-down window still allows clipboard writes, notifications and fullscreen', () => {
  const ses = makeSession(undefined)
  for (const permission of ['clipboard-sanitized-write', 'notifications', 'fullscreen']) {
    assert.equal(ses.request(permission), true, permission)
    assert.equal(ses.check(permission), true, permission)
  }
})

test('microphone capture is granted to the app page', () => {
  const ses = makeSession()
  assert.equal(ses.request('media', { mediaTypes: ['audio'], securityOrigin: `${APP_ORIGIN}/` }), true)
  assert.equal(ses.check('media', `${APP_ORIGIN}/`, { mediaType: 'audio', securityOrigin: `${APP_ORIGIN}/` }), true)
  assert.equal(ses.request('media', { mediaTypes: ['audio'], requestingUrl: `${APP_ORIGIN}/` }), true)
})

test('camera and mixed capture stay denied', () => {
  const ses = makeSession()
  assert.equal(ses.request('media', { mediaTypes: ['video'], securityOrigin: `${APP_ORIGIN}/` }), false)
  assert.equal(ses.request('media', { mediaTypes: ['audio', 'video'], securityOrigin: `${APP_ORIGIN}/` }), false)
  assert.equal(ses.request('media', { mediaTypes: [], securityOrigin: `${APP_ORIGIN}/` }), false)
  assert.equal(ses.check('media', `${APP_ORIGIN}/`, { mediaType: 'video', securityOrigin: `${APP_ORIGIN}/` }), false)
  assert.equal(ses.check('media', `${APP_ORIGIN}/`, { securityOrigin: `${APP_ORIGIN}/` }), false)
})

test('microphone capture is denied to other origins and without an app page', () => {
  const audio = { mediaTypes: ['audio'], securityOrigin: 'https://example.com/' }
  assert.equal(makeSession().request('media', audio), false)
  assert.equal(makeSession().check('media', 'https://example.com/', { mediaType: 'audio' }), false)
  assert.equal(makeSession().request('media', { mediaTypes: ['audio'] }), false)
  assert.equal(makeSession().request('media', { mediaTypes: ['audio'], requestingUrl: 'https://example.com/' }), false)
  assert.equal(makeSession().check('media', 'not a url', { mediaType: 'audio' }), false)
  const waiting = makeSession(null)
  assert.equal(waiting.request('media', { mediaTypes: ['audio'], securityOrigin: `${APP_ORIGIN}/` }), false)
  assert.equal(waiting.check('media', `${APP_ORIGIN}/`, { mediaType: 'audio' }), false)
})

test('the allowed origin follows a host restart', () => {
  const ses = makeSession()
  const next = 'http://127.0.0.1:52000'
  ses.setOrigin(next)
  assert.equal(ses.request('media', { mediaTypes: ['audio'], securityOrigin: `${APP_ORIGIN}/` }), false)
  assert.equal(ses.check('media', `${APP_ORIGIN}/`, { mediaType: 'audio' }), false)
  assert.equal(ses.request('media', { mediaTypes: ['audio'], securityOrigin: `${next}/` }), true)
  assert.equal(ses.check('media', `${next}/`, { mediaType: 'audio' }), true)
})
