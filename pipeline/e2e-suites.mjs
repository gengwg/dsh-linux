import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Every suite under test/e2e runs against each candidate, so a new suite is
// checked on the next upgrade without anyone adding it to a list. A suite that
// drives the desktop app imports its launcher or UI helpers; those go with the
// desktop check, which --skip-app leaves out.
export function e2eSuites(root) {
  const files = readdirSync(join(root, 'test/e2e')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => `test/e2e/${f}`)
  const drivesApp = (f) => /['"]\.\.\/support\/(app-ui|cdp)\.mjs['"]/.test(readFileSync(join(root, f), 'utf8'))
  return { headless: files.filter((f) => !drivesApp(f)), app: files.filter(drivesApp) }
}

// TAP on stdout gives counts to parse; spec on stderr keeps the assertion
// message that TAP puts on a line of its own.
export const E2E_REPORTERS = ['--test-reporter=tap', '--test-reporter-destination=stdout', '--test-reporter=spec', '--test-reporter-destination=stderr']

// A skipped test still exits 0: on a host without xvfb-run every desktop test
// skips, so a run with no passing test fails, and a pass reports its skips.
export function e2eResult(r, files) {
  const count = (k) => Number((r.stdout ?? '').match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? 0)
  if (r.status !== 0) {
    // Spec ends with a "failing tests" section; outside it, a passing test
    // whose title says "fails" would match too.
    const out = (r.stderr ?? '').trim()
    const at = out.lastIndexOf('failing tests:')
    const failed = (at < 0 ? out : out.slice(at)).split('\n').filter((l) => /✖|not ok|Error|fail/i.test(l)).slice(0, 6).join(' | ')
    const how = r.error?.code === 'ETIMEDOUT' ? 'timed out' : `exit ${r.status ?? r.signal}`
    return { ok: false, detail: failed ? `${how}: ${failed}` : how }
  }
  if (!count('pass')) return { ok: false, detail: `no test passed (${count('skipped')} skipped)` }
  return { ok: true, detail: `${count('pass')} passed, ${count('skipped')} skipped (${files.map((f) => f.split('/').pop()).join(', ')})` }
}

// `node --test` given no files runs its default discovery over the whole tree,
// so an empty group must fail rather than report unrelated tests as passing.
export function e2eCheck(nodeTest, files) {
  if (!files.length) return { ok: false, detail: 'no suites to run' }
  return e2eResult(nodeTest([...E2E_REPORTERS, ...files]), files)
}
