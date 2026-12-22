import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * Assert that a PID has no live process, allowing an unreaped zombie. A killed
 * process can still be exiting for a moment on a busy machine, so wait briefly.
 */
export async function assertProcessStopped(pid, timeoutMs = 2000) {
  for (const deadline = Date.now() + timeoutMs; ; await new Promise((r) => setTimeout(r, 20))) {
    try { return assertStoppedNow(pid) } catch (error) { if (Date.now() >= deadline) throw error }
  }
}

function assertStoppedNow(pid) {
  let stat
  try { stat = readFileSync(`/proc/${pid}/stat`, 'utf8') } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error
    assert.throws(() => process.kill(pid, 0), /ESRCH/)
    return
  }
  // Container PID 1 may leave an unreaped zombie. It is dead, not a live child.
  assert.equal(stat.slice(stat.lastIndexOf(') ') + 2)[0], 'Z')
}
