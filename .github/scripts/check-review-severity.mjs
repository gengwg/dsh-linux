import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const QUERY = `query($owner: String!, $repo: String!, $pullNumber: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pullNumber) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          comments(first: 1) { nodes { body } }
        }
      }
    }
  }
}`

const BLOCKING_BADGE = /!\[[^\]]*\b(high|medium)\b[^\]]*\]\(/i
const FETCH_TIMEOUT_MS = 30_000 // Bound each CI request to 30 seconds.
const OVERALL_TIMEOUT_MS = 300_000 // Bound the complete pagination run to five minutes.
const OVERALL_TIMEOUT_ERROR = 'severity-gate: overall timeout exceeded'
const REVIEW_CHECK = 'review / review' // The job ocr-review.yml calls, as GitHub names its check run.
const REVIEW_WAIT_MS = 1_500_000 // 25 minutes: the called ocr-review job's timeout-minutes (20) plus time in the queue.
const REVIEW_POLL_MS = 15_000
const translateTimeout = (error) => {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return new Error('severity-gate: GitHub API request timed out', { cause: error })
  }
  return error
}

async function getJson(path, { token, fetchImpl }) {
  let response
  try {
    response = await fetchImpl(`https://api.github.com/${path}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'dsh-review-severity-gate' },
    })
    if (response.ok) return await response.json()
  } catch (error) { throw translateTimeout(error) }
  throw new Error(`severity-gate: GitHub returned HTTP ${response.status}`)
}

/**
 * Wait for the AI review of the pull request's head to finish: until then its
 * findings are not there to count. Reviews from before the pull request was
 * opened belong to another one with the same head. A failed request only means
 * "not finished yet": the wait makes about a hundred, and one 502 must not end it.
 */
export async function waitForReview({
  owner, repo, pullNumber, token, fetchImpl = globalThis.fetch, now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const deadline = now() + REVIEW_WAIT_MS
  const get = (path) => getJson(`repos/${owner}/${repo}/${path}`, { token, fetchImpl })
  let pull
  for (;;) {
    let latest
    let problem
    try {
      pull ??= await get(`pulls/${pullNumber}`)
      const { check_runs: runs } = await get(`commits/${pull.head.sha}/check-runs?check_name=${encodeURIComponent(REVIEW_CHECK)}&per_page=100`)
      latest = runs
        .filter((run) => run.app?.slug === 'github-actions' && !(Date.parse(run.started_at) < Date.parse(pull.created_at)))
        .sort((a, b) => b.id - a.id)[0]
    } catch (error) { problem = error }
    // The reviewer skips drafts. A green gate here would still stand when the draft is marked ready.
    if (pull?.draft) throw new Error('severity-gate: this is a draft; its review and this check run when it is marked ready')
    if (latest?.status === 'completed') {
      if (!latest.started_at) throw new Error(`severity-gate: review ${latest.id} has no start time`)
      // Forks and Dependabot get no secrets, so the reviewer skips them for good.
      const neverReviewed = pull.head.repo?.full_name !== `${owner}/${repo}` || pull.user?.login === 'dependabot[bot]'
      if (latest.conclusion === 'success' || (latest.conclusion === 'skipped' && neverReviewed)) return
      // A newer run replaces a cancelled one, and one skipped while the pull request was a draft; it may not be listed yet.
      if (!['cancelled', 'skipped'].includes(latest.conclusion)) {
        throw new Error(`severity-gate: the review ended with ${latest.conclusion}; rerun it, then this check`)
      }
    }
    if (now() >= deadline) {
      throw new Error(`severity-gate: no finished review after ${REVIEW_WAIT_MS / 60_000} minutes${problem ? `; last error: ${problem.message}` : ''}`, { cause: problem })
    }
    await sleep(REVIEW_POLL_MS)
  }
}

export async function collectBlockingThreads({ owner, repo, pullNumber, token, fetchImpl = globalThis.fetch, now = Date.now }) {
  if (!owner || !repo || !Number.isSafeInteger(pullNumber) || !token || !fetchImpl) {
    throw new Error('severity-gate: missing repository, pull request, token, or fetch implementation')
  }
  const deadline = now() + OVERALL_TIMEOUT_MS
  const blocking = []
  const seen = new Set()
  const seenCursors = new Set()
  let cursor = null
  for (;;) {
    const remaining = deadline - now()
    if (remaining <= 0) throw new Error(OVERALL_TIMEOUT_ERROR)
    let response
    try {
      response = await fetchImpl('https://api.github.com/graphql', {
        signal: AbortSignal.timeout(Math.min(FETCH_TIMEOUT_MS, remaining)),
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': 'dsh-review-severity-gate',
        },
        body: JSON.stringify({ query: QUERY, variables: { owner, repo, pullNumber, cursor } }),
      })
    } catch (error) { throw translateTimeout(error) }
    if (!response.ok) throw new Error(`severity-gate: GitHub returned HTTP ${response.status}`)
    let payload
    try {
      payload = await response.json()
    } catch (error) { throw translateTimeout(error) }
    if (now() > deadline) throw new Error(OVERALL_TIMEOUT_ERROR)
    if (payload.errors) throw new Error(`severity-gate: ${payload.errors.map((error) => error.message).join('; ')}`)
    const pullRequest = payload.data?.repository?.pullRequest
    if (!pullRequest) throw new Error('severity-gate: pull request not found')
    const threads = pullRequest.reviewThreads
    if (!threads || !Array.isArray(threads.nodes) || !threads.pageInfo) {
      throw new Error('severity-gate: incomplete review-thread response')
    }
    for (const thread of threads.nodes) {
      if (thread.isResolved || seen.has(thread.id)) continue
      const first = thread.comments?.nodes?.[0]?.body
      if (typeof first !== 'string') throw new Error(`severity-gate: thread ${thread.id} has no readable first comment`)
      const severity = first.match(BLOCKING_BADGE)?.[1]?.toLowerCase()
      if (severity) {
        seen.add(thread.id)
        blocking.push({ id: thread.id, severity })
      }
    }
    if (!threads.pageInfo.hasNextPage) break
    if (!threads.pageInfo.endCursor) throw new Error('severity-gate: next page has no cursor')
    if (threads.pageInfo.endCursor === cursor) throw new Error('severity-gate: pagination cursor repeated')
    if (seenCursors.has(threads.pageInfo.endCursor)) throw new Error('severity-gate: pagination cursor cycle detected')
    seenCursors.add(threads.pageInfo.endCursor)
    cursor = threads.pageInfo.endCursor
  }
  return blocking
}

export async function run() {
  try {
    const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? '').split('/')
    const pull = { owner, repo, pullNumber: Number(process.env.PR_NUMBER), token: process.env.GITHUB_TOKEN }
    await waitForReview(pull)
    const blocking = await collectBlockingThreads(pull)
    for (const thread of blocking) console.error(`${thread.severity}: unresolved review thread ${thread.id}`)
    if (blocking.length) return 1
    console.log('No unresolved High or Medium review threads.')
    return 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run()
}
