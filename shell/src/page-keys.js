// Keys dsh's web page leaves unbound on Linux, installed in the page on every
// load ahead of its own key handlers.
//
// Ctrl+Shift+A moves keyboard focus to the waiting approval card. dsh answers
// Enter (allow once) and Esc (reject) only while the card has focus, and the
// card never takes focus on its own, so a stray Enter while typing cannot approve.
//
// Ctrl+N (new session), Ctrl+B (left sidebar), Ctrl+K (search sessions),
// Ctrl+O (add workspace) and Ctrl+, (settings) are the keys dsh's own desktop
// apps use; its browser profile for Linux has none of them, because a browser
// keeps them for itself. Each presses the button that does the same thing,
// found by its English or Chinese label (dsh's own strings for both).
// They do nothing while focus is in a dialog or menu, as in dsh's desktop apps.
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
  window.addEventListener('keydown', (event) => {
    let target, then
    if (only(event, 'KeyA', true)) target = document.querySelector('[data-approval-key]:not([aria-busy="true"]) [data-approval-scroll]')
    else if (only(event, 'KeyN', false)) target = button('New session', '新建会话')
    else if (only(event, 'KeyB', false)) target = document.querySelector('[data-sidebar-toggle]')
    else if (only(event, 'KeyK', false)) target = button('Search sessions', '搜索会话')
    else if (only(event, 'KeyO', false)) target = button('Add workspace', '添加工作区')
    else if (only(event, 'Comma', false)) { target = button('Account menu', '账号菜单'); then = openSettings }
    else return
    if (event.target instanceof Element && event.target.closest('[role=dialog],[role=menu],[role=listbox]')) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || !target) return
    if (target.tagName === 'BUTTON') { target.click(); then?.(); return }
    target.scrollIntoView({ block: 'nearest' })
    target.focus()
  }, true)
})()`
