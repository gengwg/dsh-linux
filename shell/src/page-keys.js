// Keys dsh's web page leaves unbound on Linux, installed in the page on every
// load ahead of its own key handlers.
//
// Ctrl+Shift+A moves keyboard focus to the waiting approval card. dsh answers
// Enter (allow once) and Esc (reject) only while the card has focus, and the
// card never takes focus on its own, so a stray Enter while typing cannot approve.
//
// Ctrl+N starts a new session, the key dsh's own desktop apps use; dsh's
// browser profile for Linux has none. It presses the sidebar's New session
// button, not a session row that happens to be titled "New Session".
export const installPageKeysScript = `(() => {
  if (window.__dshLinuxPageKeys) return
  window.__dshLinuxPageKeys = true
  const only = (event, code, shift) => event.ctrlKey && event.shiftKey === shift && !event.altKey && !event.metaKey && event.code === code
  window.addEventListener('keydown', (event) => {
    let target
    if (only(event, 'KeyA', true)) target = document.querySelector('[data-approval-key]:not([aria-busy="true"]) [data-approval-scroll]')
    else if (only(event, 'KeyN', false)) target = document.querySelector('button[aria-label="New session"]')
    else return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || !target) return
    if (target.tagName === 'BUTTON') { target.click(); return }
    target.scrollIntoView({ block: 'nearest' })
    target.focus()
  }, true)
})()`
