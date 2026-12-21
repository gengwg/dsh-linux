// Fallback page keys installed ahead of dsh's own key handlers.
//
// A new approval card takes keyboard focus once unless another editor or dialog
// is active; Ctrl+Shift+A returns to it.
// dsh answers Enter (allow once) and Esc (reject) only while the card has focus.
// Moving focus away does not retrigger auto-focus, so Enter outside the card is safe.
//
// Ctrl+N (new session), Ctrl+B (left sidebar), Ctrl+K (search sessions),
// Ctrl+O (add workspace) and Ctrl+, (settings) are dsh shortcut defaults on
// Linux Web via scripts/patch-linux-shortcuts.mjs, so Settings can edit them.
// Ctrl+B stays here while it is the default: the message box consumes Ctrl+B
// as bold before dsh's shortcut service sees it. A custom binding in Settings
// changes the button's aria-keyshortcuts and is left to the shortcut service.
//
// Typing a character while focus is outside any text field (on the page, a
// sidebar row or a button) moves focus to the end of the message box first, so
// the character lands there, as in other agent apps. Space is left to buttons.
// The shell turns this off with window.__dshLinuxTypeToFocus = false
// (settings.typeToFocus): with a Chinese input method on, the first key is lost
// instead of starting the word. Ctrl+V and Ctrl+Shift+V move focus the same way,
// switch or not, since a paste has no input-method problem; dsh's own paste
// handling then runs.
export const installPageKeysScript = `(() => {
  if (window.__dshLinuxPageKeys) return
  window.__dshLinuxPageKeys = true
  const only = (event, code, shift) => event.ctrlKey && event.shiftKey === shift && !event.altKey && !event.metaKey && event.code === code
  const inDialog = (el) => el instanceof Element && !!el.closest('[role=dialog],[role=menu],[role=listbox]')
  const typing = (el) => el instanceof Element && (el.isContentEditable || !!el.closest('input,textarea,select'))
  const approvalSelector = '[data-approval-key]:not([aria-busy="true"]) [data-approval-scroll]'
  const focusApproval = (target) => {
    target.scrollIntoView({ block: 'nearest' })
    target.focus()
  }
  const focusedApprovals = new WeakSet()
  const focusNewApproval = () => {
    const target = document.querySelector(approvalSelector)
    if (!target || focusedApprovals.has(target)) return
    focusedApprovals.add(target)
    const active = document.activeElement
    if (inDialog(active) || (typing(active) && active.getClientRects().length)) return
    focusApproval(target)
  }
  new MutationObserver(focusNewApproval).observe(document.body, { childList: true, subtree: true })
  focusNewApproval()
  const toComposer = (event) => {
    if (event.defaultPrevented) return
    const paste = only(event, 'KeyV', false) || only(event, 'KeyV', true)
    if (!paste) {
      if (window.__dshLinuxTypeToFocus === false) return
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
      if (event.key.length !== 1 || event.key === ' ') return
    }
    const active = document.activeElement
    if (typing(active) || inDialog(active)) return
    const composer = [...document.querySelectorAll('[contenteditable=true]')].find((c) => c.getClientRects().length && !inDialog(c))
    if (!composer) return
    composer.focus()
    const range = document.createRange()
    range.selectNodeContents(composer)
    range.collapse(false)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  }
  window.addEventListener('keydown', (event) => {
    if (only(event, 'KeyB', false)) {
      const toggle = document.querySelector('[data-sidebar-toggle]')
      if (toggle?.getAttribute('aria-keyshortcuts') !== 'Control+B' || inDialog(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggle.click()
      return
    }
    if (!only(event, 'KeyA', true)) {
      toComposer(event)
      return
    }
    if (inDialog(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    const target = document.querySelector(approvalSelector)
    if (target) focusApproval(target)
  }, true)
})()`
