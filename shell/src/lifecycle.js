// Shell-only lifecycle state. `stop` owns the final app.quit() after cleanup.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function createShellLifecycle({ relaunch, quit, exit = quit, stop, onStopError = () => {}, onQuitting = () => {} }) {
  let quitting = false
  let preserving = false
  let stopping = false
  const markQuitting = () => { quitting = true; onQuitting() }
  return {
    restart(preserve = true) {
      preserving = preserve
      markQuitting()
      relaunch()
      if (preserve) exit()
      else quit()
    },
    exit(mode = 'stop') {
      preserving = mode === 'preserve'
      markQuitting()
      quit()
    },
    beforeQuit() { markQuitting() },
    async willQuit(event) {
      if (preserving || stopping) return
      event.preventDefault()
      stopping = true
      try { await stop() } catch (error) {
        onStopError(error)
        exit()
      }
    },
    get quitting() { return quitting },
    get preserving() { return preserving },
  }
}

export function hostPage(host, waitingPath) {
  return host.stale || host.orphaned || (host.status && host.status !== 'ready') ? { kind: 'waiting', path: waitingPath } : { kind: 'host', url: host.url }
}

export async function requestRecovery(recovery) {
  let outcome
  do { outcome = await recovery.request() } while (outcome === 'retry')
  return outcome
}

export async function restartForRecovery({ startMain, onFailure }) {
  const succeeded = await startMain()
  if (!succeeded) onFailure()
  return succeeded
}

export function createReplacementMarker(stateDir) {
  const dir = join(stateDir, 'host')
  const path = join(dir, 'restart-required')
  const clear = () => rmSync(path, { force: true })
  return {
    mark() {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      chmodSync(dir, 0o700)
      writeFileSync(path, 'settings changed; replace the host before using them\n', { mode: 0o600 })
      chmodSync(path, 0o600)
    },
    clear,
    apply(host) {
      if (!existsSync(path)) return host
      if (host.attached) host.stale = true
      else clear()
      return host
    },
  }
}

export function createHostMonitor({ handle, isAlive, onExit, intervalMs = 2000 }) {
  let disposed = false
  if (handle.child) {
    const listener = (code) => { if (!disposed) { disposed = true; onExit(code) } }
    handle.child.once('exit', listener)
    return { dispose() { disposed = true; handle.child.off('exit', listener) } }
  }
  const check = () => {
    if (disposed) return
    let alive = false
    try { alive = isAlive(handle) } catch {}
    if (!alive) {
      disposed = true
      clearInterval(timer)
      onExit()
    }
  }
  const timer = setInterval(check, intervalMs)
  timer.unref()
  return { dispose() { disposed = true; clearInterval(timer) } }
}
