import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sendReadyExpr } from '../../test/support/app-ui.mjs'

const button = (visible) => ({
  disabled: false,
  innerText: 'Send message',
  getAttribute: () => null,
  getClientRects: () => visible ? [{}] : [],
})

test('sendReadyExpr requires a visible enabled Send message button by default', (t) => {
  const buttons = [button(false), button(true)]
  globalThis.document = { querySelectorAll: () => buttons }
  t.after(() => { delete globalThis.document })
  assert.equal(eval(sendReadyExpr()), true)
  buttons.reverse()
  assert.equal(eval(sendReadyExpr()), true)
  globalThis.document.querySelectorAll = () => [button(false)]
  assert.equal(eval(sendReadyExpr()), false)
  globalThis.document.querySelectorAll = () => [{ ...button(true), disabled: true }]
  assert.equal(eval(sendReadyExpr()), false)
})
