// Upstream's Session auto-resume keeps every restart report on screen until the
// user closes it. Close the ones that need nothing from the user after a while.
// A report with a failed or undecided Session stays: dismissing an undecided
// Session makes upstream forget it.
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-linux-resume-report-close'

export const Config = z.object({
  // The maximum is the longest a Node timer takes; longer ones fire at once.
  closeAfterMs: z.number().step(1).min(0).max(2_147_483_647).default(300_000),
})

const isClean = (items) => items.length > 0 && items.every((item) => item.status === 'resumed' && item.error === undefined)

/** The decision that closes each clean report, by report. */
export function cleanReports(view) {
  const reports = new Map()
  if (isClean(view.items)) reports.set('this run', { resume: [], dismiss: view.items.map((item) => item.sessionId) })
  for (const run of view.earlierRuns) {
    if (isClean(run.items)) reports.set(run.runId, { resume: [], dismiss: [], acknowledge: [run.runId] })
  }
  return reports
}

/** Close clean reports of the running service until `ctx` stops. */
function closeReports(ctx, { closeAfterMs }) {
  const service = ctx.sessionAutoResume
  const stop = new AbortController()
  const timers = new Map()
  let reports = new Map()
  const update = (view) => {
    reports = cleanReports(view)
    for (const [key, timer] of timers) {
      if (reports.has(key)) continue
      clearTimeout(timer)
      timers.delete(key)
    }
    for (const key of reports.keys()) {
      if (timers.has(key)) continue
      timers.set(key, setTimeout(() => { service.decide(reports.get(key)) }, closeAfterMs))
    }
  }
  const cancel = () => { for (const timer of timers.values()) clearTimeout(timer) }
  ctx.effect(() => () => {
    stop.abort()
    cancel()
  })
  void (async () => {
    for await (const view of service.watch(stop.signal)) update(view)
  })().catch((error) => {
    cancel()
    ctx.logger.warn(`${name}: reports stay open until closed by hand`, error)
  })
}

export function apply(ctx, config) {
  // Not a module-level inject: dsh warns at every start about a row that waits
  // for a service, and Session auto-resume is off by default.
  ctx.inject(['sessionAutoResume'], (scope) => closeReports(scope, config))
}
