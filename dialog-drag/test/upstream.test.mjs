// Checks against an installed DSH (DSH_NODE_MODULES=<dsh>/node_modules) that the
// upstream dialog structure and CSS this plugin relies on still holds. The root
// suite checks the pinned release; the upgrade pipeline checks each candidate
// before it ships. These are intentional source-contract guards: an upstream
// formatting or CSS-variable change may require updating a pattern, but a
// failure must be reviewed before the candidate ships. The header checks assert
// the title/header rows still fit the client's 64px drag band, not exact CSS
// property spelling where avoidable.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.DSH_NODE_MODULES
const HEADER_BAND = Number(/const HEADER_HEIGHT = (\d+)/.exec(
  readFileSync(new URL('../client.js', import.meta.url), 'utf8'),
)?.[1])
assert.ok(Number.isFinite(HEADER_BAND), 'HEADER_HEIGHT not found in dialog-drag/client.js')
before(() => {
  if (!root) throw new Error('DSH_NODE_MODULES must be set to an installed DSH node_modules')
  if (!existsSync(join(root, '@deepseek-ai/dsh/package.json'))) {
    throw new Error(`DSH_NODE_MODULES does not point at an installed DSH node_modules: ${root}`)
  }
})
const read = (rel) => {
  const file = join(root, '@deepseek-ai', rel)
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`upstream source not found at ${file}; check DSH_NODE_MODULES`, { cause: error })
  }
}
function ruleOf(css, name) {
  const matches = [...css.matchAll(new RegExp(`(^|\\n)\\.${name}\\s*\\{([^}]*)\\}`, 'g'))]
  assert.equal(matches.length, 1, `expected exactly one top-level .${name} rule; review dialog-drag/test/upstream.test.mjs`)
  return matches[0][2]
}

test('the Modal primitive still renders a centered aria-modal dialog', () => {
  const modal = read('dsh-client-ui-primitives/src/client/Modal.tsx')
  assert.match(modal, /role="dialog"/)
  assert.match(modal, /aria-modal="true"/)
  assert.match(modal, /data-shortcut-modal=\{shortcutModal\}/)
  const css = read('dsh-client-ui-primitives/src/client/Modal.module.css')
  const rootRule = ruleOf(css, 'root')
  assert.match(rootRule, /position:\s*fixed/)
  assert.match(rootRule, /display:\s*flex/)
  assert.match(rootRule, /align-items:\s*center/)
  assert.match(rootRule, /justify-content:\s*center/)
})

test('the Modal header fits inside the 64px drag band', () => {
  const css = read('dsh-client-ui-primitives/src/client/Modal.module.css')
  const headerRule = ruleOf(css, 'header')
  const closeRule = ruleOf(css, 'close')
  const titleRule = ruleOf(css, 'title')
  const paddingMatch = headerRule.match(/padding:\s*(\d+)px\s+\d+px\s+(\d+)px/)
  const padding = paddingMatch ? [Number(paddingMatch[1]), Number(paddingMatch[2])] : undefined
  const closeHeight = Number(closeRule.match(/height:\s*(\d+)px/)?.[1])
  const titleLine = Number(titleRule.match(/line-height:\s*(\d+)px/)?.[1])
  assert.ok(padding, 'Modal header padding shape changed; review dialog-drag/test/upstream.test.mjs')
  assert.ok(Number.isFinite(closeHeight) && Number.isFinite(titleLine), 'Modal control sizes changed; review dialog-drag/test/upstream.test.mjs')
  assert.ok(padding[0] + Math.max(closeHeight, titleLine) + padding[1] <= HEADER_BAND, 'Modal header no longer fits the drag band')
})

test('the Settings shell still renders a fixed centered aria-modal panel', () => {
  const rootTsx = read('dsh-client-ui-settings-general/src/client/SettingsRoot.tsx')
  assert.match(rootTsx, /data-shortcut-modal="settings"/)
  assert.match(rootTsx, /role="dialog"/)
  assert.match(rootTsx, /aria-modal="true"/)
  const css = read('dsh-client-ui-settings-general/src/client/SettingsRoot.module.css')
  const overlayRule = ruleOf(css, 'overlay')
  assert.match(overlayRule, /position:\s*fixed/)
  assert.match(overlayRule, /align-items:\s*center/)
  assert.match(overlayRule, /justify-content:\s*center/)
})

test('Settings can still be resized: panel beside its mask, sized by one class, full-window below 768px', () => {
  const rootTsx = read('dsh-client-ui-settings-general/src/client/SettingsRoot.tsx')
  assert.match(rootTsx, /<div className=\{css\.overlay\}[^>]*>\s*<div className=\{css\.mask\}[^>]*onClick=\{onClose\} \/>\s*<div [^>]*data-shortcut-modal="settings"/)
  const css = read('dsh-client-ui-settings-general/src/client/SettingsRoot.module.css')
  const panelRule = ruleOf(css, 'panel')
  assert.match(panelRule, /(^|\n)\s*width:\s*\d+px;/)
  assert.match(panelRule, /(^|\n)\s*height:\s*[^;!]+;/)
  assert.doesNotMatch(panelRule, /min-width|min-height|max-height/)
  assert.match(css, /@media \(max-width: 767px\)/)
  // The corner grip reaches 14px into the panel and must miss the close button.
  const [top, right] = ruleOf(css, 'header').match(/padding:\s*(\d+)px\s+(\d+)px/).slice(1).map(Number)
  assert.ok(Math.max(top, right) >= 14, 'Settings close button moved under the corner resize grip')
})

test('the Shortcuts reference still uses the headless Modal with a header title', () => {
  const reference = read('dsh-client-ui-shortcuts/src/client/Reference.tsx')
  assert.match(reference, /shortcutModal="shortcuts"/)
  assert.match(reference, /<header className=\{css\.header\}>/)
  const css = read('dsh-client-ui-shortcuts/src/client/Reference.module.css')
  const headerRule = ruleOf(css, 'header')
  const height = Number(headerRule.match(/flex:\s*0 0 (\d+)px/)?.[1])
  assert.ok(Number.isFinite(height), 'Shortcuts header height changed; review dialog-drag/test/upstream.test.mjs')
  assert.ok(height <= HEADER_BAND, 'Shortcuts header no longer fits the drag band')
})

test('the Settings title row stays within the 64px drag header band', () => {
  const css = read('dsh-client-ui-settings-general/src/client/SettingsRoot.module.css')
  const titleRule = ruleOf(css, 'navTitle')
  const padding = titleRule.match(/padding:\s*(\d+)px\s+\d+px\s+(\d+)px\s+\d+px/)?.slice(1, 3).map(Number)
  const lineHeight = Number(titleRule.match(/line-height:\s*(\d+)px/)?.[1])
  assert.ok(padding?.length === 2, 'Settings title padding shape changed; review dialog-drag/test/upstream.test.mjs')
  assert.ok(Number.isFinite(lineHeight), 'Settings title line height changed; review dialog-drag/test/upstream.test.mjs')
  assert.ok(padding[0] + lineHeight + padding[1] <= HEADER_BAND, 'Settings title row no longer fits the drag band')
})
