// Checks against an installed DSH (DSH_NODE_MODULES=<dsh>/node_modules) that the
// upstream dialog structure and CSS this plugin relies on still holds. The root
// suite checks the pinned release; the upgrade pipeline checks each candidate
// before it ships. These are intentional source-contract guards: an upstream
// formatting change may require updating a pattern, but a failure must be
// reviewed before the candidate ships.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.DSH_NODE_MODULES
const skip = root ? false : 'set DSH_NODE_MODULES to an installed DSH node_modules'
const read = (rel) => {
  const file = join(root, '@deepseek-ai', rel)
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`upstream source not found at ${file}; check DSH_NODE_MODULES`, { cause: error })
  }
}

test('DSH_NODE_MODULES is set for upstream contract checks', () => {
  assert.ok(root, 'DSH_NODE_MODULES must be set for dialog-drag contract tests')
})

test('the Modal primitive still renders a centered aria-modal dialog', { skip }, () => {
  const modal = read('dsh-client-ui-primitives/src/client/Modal.tsx')
  assert.match(modal, /role="dialog"/)
  assert.match(modal, /aria-modal="true"/)
  assert.match(modal, /data-shortcut-modal=\{shortcutModal\}/)
  const css = read('dsh-client-ui-primitives/src/client/Modal.module.css')
  const rootRule = css.match(/\.root\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(rootRule, /position:\s*fixed/)
  assert.match(rootRule, /display:\s*flex/)
  assert.match(rootRule, /align-items:\s*center/)
  assert.match(rootRule, /justify-content:\s*center/)
})

test('the Settings shell still renders a fixed centered aria-modal panel', { skip }, () => {
  const rootTsx = read('dsh-client-ui-settings-general/src/client/SettingsRoot.tsx')
  assert.match(rootTsx, /data-shortcut-modal="settings"/)
  assert.match(rootTsx, /role="dialog"/)
  assert.match(rootTsx, /aria-modal="true"/)
  const css = read('dsh-client-ui-settings-general/src/client/SettingsRoot.module.css')
  const overlayRule = css.match(/\.overlay\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(overlayRule, /position:\s*fixed/)
  assert.match(overlayRule, /align-items:\s*center/)
  assert.match(overlayRule, /justify-content:\s*center/)
})

test('the Shortcuts reference still uses the headless Modal with a header title', { skip }, () => {
  const reference = read('dsh-client-ui-shortcuts/src/client/Reference.tsx')
  assert.match(reference, /shortcutModal="shortcuts"/)
  assert.match(reference, /<header className=\{css\.header\}>/)
  const css = read('dsh-client-ui-shortcuts/src/client/Reference.module.css')
  const headerRule = css.match(/\.header\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(headerRule, /flex:\s*0 0 46px/)
})

test('the Settings title row stays within the 64px drag header band', { skip }, () => {
  const css = read('dsh-client-ui-settings-general/src/client/SettingsRoot.module.css')
  const titleRule = css.match(/\.navTitle\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(titleRule, /padding:\s*22px 12px 8px 24px/)
  assert.match(titleRule, /line-height:\s*24px/)
})
