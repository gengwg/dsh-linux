import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Every suite under test/e2e runs against each candidate, so a new suite is
// checked on the next upgrade without anyone adding it to a list. A suite that
// drives the desktop app imports its UI helpers; those go with the desktop
// check, which --skip-app leaves out.
export function e2eSuites(root) {
  const files = readdirSync(join(root, 'test/e2e')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => `test/e2e/${f}`)
  const drivesApp = (f) => readFileSync(join(root, f), 'utf8').includes("'../support/app-ui.mjs'")
  return { headless: files.filter((f) => !drivesApp(f)), app: files.filter(drivesApp) }
}
