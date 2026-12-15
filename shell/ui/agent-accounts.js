const status = document.querySelector('#status')
const enabled = document.querySelector('#enabled')
const test = document.querySelector('#test')
const usage = document.querySelector('#usage')
const result = document.querySelector('#result')

function show(message, error = false) {
  result.textContent = message
  result.classList.toggle('error', error)
}
async function refresh() {
  try {
    const state = await window.dshAgentAccounts.state()
    if (!state.ok) {
      status.textContent = state.error
      enabled.disabled = true
      test.disabled = true
      return
    }
    status.textContent = `Cursor: ${state.message}`
    enabled.checked = state.enabled
    const signedIn = state.found && state.authenticated === true
    // Allow turning delegation off even when Cursor is no longer signed in.
    enabled.disabled = !signedIn && !state.enabled
    test.disabled = !signedIn
  } catch (error) {
    status.textContent = error.message
    enabled.disabled = true
    test.disabled = true
  }
}

enabled.addEventListener('change', async () => {
  enabled.disabled = true
  test.disabled = true
  try {
    const answer = await window.dshAgentAccounts.setEnabled(enabled.checked)
    show(answer.ok ? (answer.warning ?? 'Delegation setting saved.') : answer.error, !answer.ok || Boolean(answer.warning))
  } catch (error) {
    show(error.message, true)
  } finally {
    await refresh()
  }
})

test.addEventListener('click', async () => {
  enabled.disabled = true
  test.disabled = true
  show('Running a read-only Cursor ACP test…')
  try {
    const answer = await window.dshAgentAccounts.test()
    show(answer.ok ? answer.message : answer.error, !answer.ok)
  } catch (error) {
    show(error.message, true)
  } finally {
    await refresh()
  }
})

usage.addEventListener('click', async () => {
  usage.disabled = true
  show('Opening usage…')
  try {
    const answer = await window.dshAgentAccounts.openUsage()
    show(answer.ok ? 'Usage opened.' : answer.error, !answer.ok)
  } catch (error) {
    show(error.message, true)
  } finally {
    usage.disabled = false
  }
})

refresh()
