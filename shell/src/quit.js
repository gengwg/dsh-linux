// One interactive Quit decision at a time. Unknown activity is never idle.
export function createQuitCoordinator({ checkRunning, ask, quit }) {
  let pending
  function request() {
    if (pending) return pending
    pending = (async () => {
      let titles = []
      let checked = true
      try { titles = await checkRunning() } catch { checked = false }
      if (checked && titles.length === 0) {
        await quit('stop')
        return 'stop'
      }
      const choice = await ask({ titles, checked })
      if (choice !== 'preserve' && choice !== 'stop') return 'cancelled'
      await quit(choice)
      return choice
    })().finally(() => { pending = undefined })
    return pending
  }
  return { request, get pending() { return !!pending } }
}
