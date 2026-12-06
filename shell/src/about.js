import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Options for app.setAboutPanelOptions. Linux shows no build version, so dsh's goes in the version line. */
export function aboutPanelOptions({ appVersion, runtime, icon }) {
  let dsh = 'unknown'
  try { dsh = JSON.parse(readFileSync(join(runtime, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')).version } catch {}
  return { applicationName: 'DSH for Linux', applicationVersion: `${appVersion} (dsh ${dsh})`, iconPath: icon }
}
