#!/usr/bin/env node
// Desktop notices for the upgrade pipeline on the build host. Runs on your own
// machine (hourly, from dsh-linux-watch@.timer), reads each channel's last
// result over ssh, and notifies when a channel fails or stable has a newly
// tested package. Nothing runs on the host but reads, and no credential lives
// there for this.
//   node pipeline/watch.mjs dshbuild@<host>
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const CHANNELS = ['stable', 'edge', 'next']
// You install from stable only; edge and next failures still warn of what stable will get.
const BUILD_NOTICES = ['stable']

// Everything below comes from the build host, which runs unreviewed code: a
// field reaches a notice only in the shape the pipeline writes, so a rewritten
// report cannot put a command into the scp hint or markup into the notice.
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/
const DEB = /^dist\/(stable|edge|next)\/[A-Za-z0-9._+~-]+\.deb$/
const RESULT = /^[a-z-]+$/
const plain = (text) => String(text).replace(/[^\w .:+-]/g, '').slice(0, 80)

// prev: what was last seen, per channel; now: { channel: { result, report } }.
// A failure is reported once per (result, candidate), so a broken run that
// retries every 6 hours notifies once, and a new candidate failing notifies again.
export function notices(prev, now, host) {
  const out = []
  const seen = {}
  for (const [channel, { result: rawResult, report: rawReport }] of Object.entries(now)) {
    if (!CHANNELS.includes(channel)) continue
    const result = RESULT.test(rawResult ?? '') ? rawResult : 'unreadable'
    const report = rawReport && (!VERSION.test(rawReport.candidate ?? '') || !Array.isArray(rawReport.checks)) ? { ok: false, candidate: 'unknown', checks: [{ name: 'report has unexpected content', ok: false }] } : rawReport
    const before = prev?.[channel] ?? {}
    const failed = result !== 'success' || report?.ok === false
    const failKey = failed ? `${result}|${report?.candidate ?? ''}` : undefined
    const build = report?.ok && report.checks?.find((c) => c.name === 'build .deb' && c.ok && DEB.test(c.detail ?? ''))
    const built = build ? report.finishedAt : before.built
    seen[channel] = { failKey, built }
    if (!prev) continue // first run: remember, don't replay history
    if (failed && failKey !== before.failKey) {
      const what = report?.ok === false ? `dsh ${report.candidate} failed ${report.checks.filter((c) => !c.ok).map((c) => plain(c.name)).join(', ')}` : `the run ended with ${result}`
      out.push({ urgency: 'critical', title: `DSH for Linux: ${channel} pipeline failed`, body: `${what}. ssh ${host} journalctl --user -u dsh-linux-upgrade@${channel}` })
    }
    if (build && BUILD_NOTICES.includes(channel) && built !== before.built) {
      out.push({ urgency: 'normal', title: `DSH for Linux: dsh ${report.candidate} passed (${channel})`, body: `Tested package ready: scp '${host}:projects/dsh-linux/${build.detail}' ~/Downloads/`, candidate: report.candidate })
    }
  }
  return { out, seen }
}

// The real-account check reads your keyring. It runs these files, and nothing
// from node_modules; the shared checkout may hold another session's branch or
// edits, so each must match origin/main byte for byte before it is loaded.
export const LIVE_CHECK_FILES = ['pipeline/live-check.mjs', 'plugins/src/settings.cjs', 'plugins/src/secret-tool.js']

// hash-object --no-filters and rev-parse run no filter, hook or fsmonitor from
// .git/config, and refs/remotes/ cannot be shadowed by a local branch or tag.
export function reviewedFiles(dir, files = LIVE_CHECK_FILES) {
  const git = (...args) => spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd: dir, encoding: 'utf8' })
  for (const file of files) {
    const reviewed = git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/main:${file}`).stdout.trim()
    const local = git('hash-object', '--no-filters', '--', file).stdout.trim()
    if (!reviewed || local !== reviewed) return { ok: false, detail: `${file} differs from origin/main` }
  }
  return { ok: true }
}

// Text from GitHub, GitLab or a provider must not become notice markup.
const noMarkup = (text) => String(text).replace(/[<>&]/g, '')

export function summary(version, results) {
  const failed = results.filter((r) => r.status === 'fail')
  return {
    urgency: failed.length ? 'critical' : 'normal',
    title: `DSH for Linux: real-account check for dsh ${version} ${failed.length ? 'failed' : 'passed'}`,
    body: results.map((r) => noMarkup(`${r.status}: ${r.name}: ${r.detail}`)).join('\n'),
  }
}

// A newly tested stable build gets the real-account check, run here and never
// on the build host, once per version: the host could otherwise repeat the
// paid prompt hourly by rewriting finishedAt.
export async function liveCheckNotices(out, { checked, checkout, check }) {
  const notices = []
  for (const { candidate } of out.filter((n) => n.candidate && n.candidate !== checked)) {
    const reviewed = checkout()
    if (!reviewed.ok) {
      notices.push({ urgency: 'normal', title: `DSH for Linux: real-account check for dsh ${candidate} skipped`, body: noMarkup(reviewed.detail) })
      continue
    }
    // Recorded only once a run completes; a skipped or failed start is retried
    // with the next build notice.
    try {
      notices.push(summary(candidate, await check(candidate)))
      checked = candidate
    } catch (error) {
      notices.push({ urgency: 'critical', title: `DSH for Linux: real-account check for dsh ${candidate} could not run`, body: noMarkup(error.message) })
    }
  }
  return { notices, checked }
}

// Lines starting with '@' separate channels; a report is JSON, whose lines never start with '@'.
export const REMOTE = `dir="\${XDG_STATE_HOME:-$HOME/.local/state}/dsh-linux-pipeline"
for c in ${CHANNELS.join(' ')}; do
  echo "@$c $(systemctl --user show -p Result --value "dsh-linux-upgrade@$c.service")"
  f=$(ls -t "$dir"/*-"$c".json 2>/dev/null | head -n 1)
  if [ -n "$f" ]; then cat "$f"; fi
done
`

export function parseRemote(text) {
  const now = {}
  for (const block of text.split(/^@/m).slice(1)) {
    const nl = block.indexOf('\n')
    const [channel, result] = block.slice(0, nl === -1 ? undefined : nl).trim().split(' ')
    const json = nl === -1 ? '' : block.slice(nl + 1).trim()
    let report = null
    try { report = json ? JSON.parse(json) : null } catch { report = { candidate: 'unknown', checks: [] } }
    now[channel] = { result, report }
  }
  return now
}

if (import.meta.main) {
  const host = process.argv[2]
  if (!host) { console.error('usage: node pipeline/watch.mjs <user@host>'); process.exit(2) }
  // -a and no shared connection: the host runs unreviewed code, so it must
  // never see this machine's ssh agent.
  const text = execFileSync('ssh', ['-a', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ControlPath=none', '-o', 'ClearAllForwardings=yes', host, 'sh -s'], { input: REMOTE, encoding: 'utf8', timeout: 60_000 })
  const statePath = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'dsh-linux-watch.json')
  const prev = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : undefined
  const now = parseRemote(text)
  const { out, seen } = notices(prev, now, host)
  const live = await liveCheckNotices(out, {
    checked: prev?.liveChecked,
    checkout: () => reviewedFiles(resolve(import.meta.dirname, '..')),
    // Loaded only now, after its files matched origin/main.
    check: async (version) => (await import('./live-check.mjs')).liveChecks({ version }),
  })
  out.push(...live.notices)
  for (const n of out) execFileSync('notify-send', ['--app-name=DSH for Linux', '-u', n.urgency, n.title, n.body])
  mkdirSync(dirname(statePath), { recursive: true })
  writeFileSync(statePath, `${JSON.stringify({ ...seen, liveChecked: live.checked }, null, 2)}\n`)
  for (const [c, { result, report }] of Object.entries(now)) console.log(plain(`${c}: ${result}, last report ${report ? `${report.candidate} ok=${report.ok} at ${report.finishedAt}` : 'none'}`))
  console.log(out.length ? `notified: ${out.map((n) => n.title).join('; ')}` : 'nothing new')
}
