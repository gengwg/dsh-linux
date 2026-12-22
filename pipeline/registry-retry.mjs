// npm audit signatures fails the same way for a registry hiccup (an HTML or "OK"
// body where JSON was expected, a reset connection, a 5xx) as for a real
// verification failure. Only the first kind is worth another attempt.
const TRANSPORT = /invalid json response body|socket hang up|\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|ENOTFOUND|E429|E5\d\d)\b/
// npm's verdict lines (possibly colored) and error codes, from lib/utils/verify-signatures.js.
const VERDICT = /(invalid|missing)\S* (registry signatures?|attestations?)|EINTEGRITYSIGNATURE|EATTESTATIONVERIFY|EMISSINGSIGNATUREKEY/i

/** True when npm's output shows a transport fault and no signature verdict. */
export const transientRegistryFailure = (output) => TRANSPORT.test(output) && !VERDICT.test(output)

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Run a spawnSync-style command, retrying only transient registry faults. */
export function retryTransient(run, { attempts = 3, pauseMs = 5_000, pause = sleep } = {}) {
  let result
  for (let attempt = 1; ; attempt++) {
    result = run(attempt)
    if (result.status === 0 || attempt === attempts || !transientRegistryFailure(`${result.stdout ?? ''}${result.stderr ?? ''}`)) {
      return { result, attempts: attempt }
    }
    pause(pauseMs * attempt)
  }
}

// Some edges of registry.npmjs.org hold an "OK" body for an attestation, cached
// for a year (npm/cli#10368), and npm keeps its own copy too. The registry's
// other hostname has a separate cache; signatures are verified the same way.
/** Run `npm audit signatures`, retrying transport faults through registry.npmjs.com. */
export const auditSignatures = (npm, options) => retryTransient(
  (attempt) => npm(['audit', 'signatures', ...(attempt > 1 ? ['--registry=https://registry.npmjs.com/'] : [])]), options)
