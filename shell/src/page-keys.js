// Keys dsh's web page leaves unbound on Linux, installed in the page on every
// load ahead of its own key handlers.
//
// A new approval card takes keyboard focus once unless another editor or dialog
// is active; Ctrl+Shift+A returns to it.
// dsh answers Enter (allow once) and Esc (reject) only while the card has focus.
// Moving focus away does not retrigger auto-focus, so Enter outside the card is safe.
//
// Ctrl+N (new session), Ctrl+B (left sidebar), Ctrl+K (search sessions),
// Ctrl+O (add workspace) and Ctrl+, (settings) are the keys dsh's own desktop
// apps use; its browser profile for Linux has none of them, because a browser
// keeps them for itself. Each presses the button that does the same thing,
// found by its English or Chinese label (dsh's own strings for both).
// They do nothing while focus is in a dialog or menu, as in dsh's desktop apps.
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
  const button = (...labels) => [...document.querySelectorAll('button[aria-label]')].find((b) => labels.includes(b.getAttribute('aria-label')))
  // Settings sits in the account menu, which renders its items after the click;
  // look for up to two seconds, then leave the menu open for the user.
  const openSettings = () => {
    const until = performance.now() + 2000
    const pick = () => {
      const item = [...document.querySelectorAll('[role=menuitem]')].find((i) => i.getClientRects().length && ['Settings', '设置'].includes(i.innerText.trim()))
      if (item) item.click()
      else if (performance.now() < until) requestAnimationFrame(pick)
    }
    requestAnimationFrame(pick)
  }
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
    let target, then
    if (only(event, 'KeyA', true)) target = document.querySelector(approvalSelector)
    else if (only(event, 'KeyN', false)) target = button('New session', '新建会话')
    else if (only(event, 'KeyB', false)) target = document.querySelector('[data-sidebar-toggle]')
    else if (only(event, 'KeyK', false)) target = button('Search sessions', '搜索会话')
    else if (only(event, 'KeyO', false)) target = button('Add workspace', '添加工作区')
    else if (only(event, 'Comma', false)) { target = button('Account menu', '账号菜单'); then = openSettings }
    else { toComposer(event); return }
    if (inDialog(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || !target) return
    if (target.tagName === 'BUTTON') { target.click(); then?.(); return }
    focusApproval(target)
  }, true)
})()`
