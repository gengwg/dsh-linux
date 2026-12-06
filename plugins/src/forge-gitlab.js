// GitLab merge requests in dsh's change-request panel, read through the GitLab
// CLI (`glab`) and its login on the host, like upstream's GitHub provider uses
// `gh`. Read-only: it shows status, pipeline jobs, approvals and diffs, and
// never changes a merge request (marking ready and merging are refused).
import { execFile } from 'node:child_process'
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-linux-forge-gitlab'
export const inject = ['forge']

export const Config = z.object({
  glabCommand: z.string().default('glab').description('GitLab CLI executable name or absolute path.'),
  hosts: z.array(z.string()).default(['gitlab.com']).description('GitLab hosts this provider serves; list self-managed hosts explicitly.'),
  timeoutMs: z.natural().default(30_000).description('Deadline for one glab call.'),
})

const READ_ONLY = { code: 'failed', message: 'DSH for Linux shows GitLab merge requests read-only; change this one in GitLab or with glab.' }
const PAGE = 100

/** Runs `glab`; resolves { code, stdout, stderr }, with code 'ENOENT' when glab is missing. */
export function glabRunner({ glabCommand, timeoutMs }) {
  return (args, signal) => new Promise((resolve) => {
    execFile(glabCommand, args, { signal, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr: stderr || error?.message || '' })
    })
  })
}

// https://host/group/sub/name(.git), git@host:group/name.git, ssh://git@host:22/group/name.git
const REMOTE = /^(?:https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|(?:[^@/:]+@)?([^/:]+):)(.+?)(?:\.git)?\/?$/
const MR_URL = /^https?:\/\/([^/:]+)(?::\d+)?\/(.+?)\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/

function splitPath(path) {
  const parts = path.split('/').filter(Boolean)
  if (parts.length < 2 || parts.includes('-')) return undefined
  return { owner: parts.slice(0, -1).join('/'), name: parts.at(-1) }
}

const JOB_STATE = {
  success: 'success', failed: 'failure', canceled: 'cancelled', canceling: 'cancelled', skipped: 'skipped', manual: 'neutral',
  created: 'pending', pending: 'pending', running: 'pending', preparing: 'pending', scheduled: 'pending', waiting_for_resource: 'pending', waiting_for_callback: 'pending',
}

export function checkFromJob(job) {
  const state = job.status === 'failed' && job.allow_failure ? 'neutral' : (JOB_STATE[job.status] ?? 'neutral')
  return { name: job.name, state, url: job.web_url ?? null, workflow: job.stage ?? null, startedAt: job.started_at ?? null, completedAt: job.finished_at ?? null, rerun: null }
}

export function rollup(checks) {
  if (!checks.length) return 'none'
  if (checks.some((c) => c.state === 'failure')) return 'failure'
  if (checks.some((c) => c.state === 'pending')) return 'pending'
  return 'success'
}

function lineCounts(diffs) {
  let additions = 0
  let deletions = 0
  for (const d of diffs ?? []) {
    for (const line of (d.diff ?? '').split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions++
      else if (line.startsWith('-') && !line.startsWith('---')) deletions++
    }
  }
  return { additions, deletions }
}

/** Maps GitLab's merge request, pipeline jobs, approvals, discussions and diffs to a forge snapshot. */
export function snapshotFrom(ref, { mr, jobs = [], approvals, discussions = [], diffs }) {
  const checks = jobs.map(checkFromJob)
  const approvedBy = (approvals?.approved_by ?? []).map((a) => a.user).filter(Boolean)
  const approved = new Set(approvedBy.map((u) => u.username))
  const reviewers = [
    ...(mr.reviewers ?? []).map((u) => ({ kind: 'user', login: u.username, avatarUrl: u.avatar_url ?? null, requested: !approved.has(u.username), codeOwner: false, verdict: approved.has(u.username) ? 'approved' : null, reviewedSha: null })),
    ...approvedBy.filter((u) => !(mr.reviewers ?? []).some((r) => r.username === u.username))
      .map((u) => ({ kind: 'user', login: u.username, avatarUrl: u.avatar_url ?? null, requested: false, codeOwner: false, verdict: 'approved', reviewedSha: null })),
  ]
  const reviewDecision = approvedBy.length && approvals?.approved !== false ? 'approved' : (approvals?.approvals_left ?? 0) > 0 ? 'review-required' : 'none'
  const unresolved = discussions.filter((d) => (d.notes ?? []).some((n) => n.resolvable && !n.resolved)).length
  const state = mr.state === 'opened' ? 'open' : mr.state === 'merged' ? 'merged' : 'closed'
  return {
    ref,
    url: mr.web_url,
    title: mr.title,
    state,
    draft: Boolean(mr.draft ?? mr.work_in_progress),
    author: mr.author?.username ?? null,
    headBranch: mr.source_branch,
    headSha: mr.sha,
    baseBranch: mr.target_branch,
    ...(mr.diff_refs?.base_sha ? { baseSha: mr.diff_refs.base_sha } : {}),
    ...lineCounts(diffs),
    mergeability: mr.has_conflicts ? 'conflicting' : mr.detailed_merge_status === 'mergeable' ? 'mergeable' : 'unknown',
    // Nothing here merges, so the panel offers no merge or branch update.
    mergeReady: false,
    mergeMethods: [],
    branchUpdates: [],
    reviewDecision,
    reviewers,
    reviewersTruncated: false,
    canRequestReviews: false,
    checks,
    checksRollup: rollup(checks),
    checksTruncated: jobs.length >= PAGE,
    canRerunChecks: false,
    unresolvedThreads: unresolved,
    threadsTruncated: discussions.length >= PAGE,
    closingIssues: [],
    closingIssuesTruncated: false,
    updatedAt: mr.updated_at,
    closedAt: mr.merged_at ?? mr.closed_at ?? null,
  }
}

function failure(result) {
  const text = `${result.stderr}${result.stdout}`
  if (result.code === 'ENOENT') return { code: 'unavailable', message: 'glab, the GitLab CLI, is not installed.' }
  if (/\b404\b|not found/i.test(text)) return { code: 'not-found', message: text.trim().slice(0, 300) }
  if (/\b401\b|unauthori[sz]ed|not logged in|authenticat/i.test(text)) return { code: 'unauthenticated', message: text.trim().slice(0, 300) }
  return { code: 'unavailable', message: text.trim().slice(0, 300) || 'glab failed' }
}

class GlabError extends Error {
  constructor(failure) { super(failure.message); this.failure = failure }
}

export class GitLabProvider {
  forge = 'gitlab'

  constructor(run, hosts) {
    this.run = run
    this.hosts = hosts.map((h) => h.toLowerCase())
  }

  async api(host, path, signal, { raw = false } = {}) {
    const r = await this.run(['api', '--hostname', host, path], signal)
    if (r.code !== 0) throw new GlabError(failure(r))
    return raw ? r.stdout : JSON.parse(r.stdout)
  }

  project(repository) {
    return encodeURIComponent(`${repository.owner}/${repository.name}`)
  }

  repositoryFromRemote(url) {
    const m = REMOTE.exec(url.trim())
    if (!m) return undefined
    const host = (m[1] ?? m[2] ?? m[3]).toLowerCase()
    const path = splitPath(m[4])
    return this.hosts.includes(host) && path ? { forge: this.forge, host, ...path } : undefined
  }

  changeRequestFromUrl(url) {
    const m = MR_URL.exec(url.trim())
    if (!m || !this.hosts.includes(m[1].toLowerCase())) return undefined
    const path = splitPath(m[2])
    return path ? { repository: { forge: this.forge, host: m[1].toLowerCase(), ...path }, number: Number(m[3]) } : undefined
  }

  changeRequestUrl(ref) {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/-/merge_requests/${ref.number}`
  }

  fileUrl(ref, commit, path) {
    const { host, owner, name } = ref.repository
    return `https://${host}/${owner}/${name}/-/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`
  }

  async snapshot(ref, signal) {
    const { host } = ref.repository
    const mrPath = `projects/${this.project(ref.repository)}/merge_requests/${ref.number}`
    const mr = await this.api(host, mrPath, signal)
    const optional = (p) => p.catch(() => undefined)
    const [jobs, approvals, discussions, diffs] = await Promise.all([
      // A fork's pipeline runs in the fork's project, not the target's.
      mr.head_pipeline ? optional(this.api(host, `projects/${mr.head_pipeline.project_id ?? this.project(ref.repository)}/pipelines/${mr.head_pipeline.id}/jobs?per_page=${PAGE}`, signal)) : [],
      optional(this.api(host, `${mrPath}/approvals`, signal)),
      optional(this.api(host, `${mrPath}/discussions?per_page=${PAGE}`, signal)),
      optional(this.api(host, `${mrPath}/diffs?per_page=${PAGE}`, signal)),
    ])
    return snapshotFrom(ref, { mr, jobs: jobs ?? [], approvals, discussions, diffs })
  }

  async fetch(refs, signal) {
    const { changeRequestKey } = await import('@deepseek-ai/dsh-experimental-forge')
    const entries = await Promise.all(refs.map(async (ref) => {
      try { return [changeRequestKey(ref), await this.snapshot(ref, signal)] } catch (error) {
        return [changeRequestKey(ref), error instanceof GlabError ? error.failure : { code: 'unavailable', message: String(error?.message ?? error) }]
      }
    }))
    return new Map(entries)
  }

  async fetchChecks(ref, signal) {
    try { return await this.snapshot(ref, signal) } catch (error) {
      return error instanceof GlabError ? error.failure : { code: 'unavailable', message: String(error?.message ?? error) }
    }
  }

  async findByHead(repository, branch, signal) {
    const project = this.project(repository)
    try {
      const info = await this.api(repository.host, `projects/${project}`, signal)
      if (branch === info.default_branch) return []
      const mrs = await this.api(repository.host, `projects/${project}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}&per_page=${PAGE}`, signal)
      return mrs.filter((mr) => mr.source_project_id === mr.target_project_id).map((mr) => ({ repository, number: mr.iid }))
    } catch (error) {
      if (error instanceof GlabError) return []
      throw error
    }
  }

  async readiness(host, signal) {
    const r = await this.run(['auth', 'status', '--hostname', host], signal)
    if (r.code === 0) return { state: 'ready', message: null }
    if (r.code === 'ENOENT') return { state: 'unavailable', message: 'Install glab, the GitLab CLI, to see merge requests here.' }
    return { state: 'unauthenticated', message: `Run \`glab auth login --hostname ${host}\` to see merge requests here.` }
  }

  async markReady() { return READ_ONLY }

  async merge() { return READ_ONLY }

  async diff(ref, headSha, signal, base) {
    if (base !== undefined) return { code: 'unsupported', message: 'Diffs between two pushes are not available for GitLab here.' }
    const mrPath = `projects/${this.project(ref.repository)}/merge_requests/${ref.number}`
    try {
      const mr = await this.api(ref.repository.host, mrPath, signal)
      if (mr.sha !== headSha) return { code: 'stale', message: 'The merge request has new commits.' }
      return await this.api(ref.repository.host, `${mrPath}/raw_diffs`, signal, { raw: true })
    } catch (error) {
      if (error instanceof GlabError) return error.failure
      throw error
    }
  }

  async fileText(ref, commit, path, signal) {
    try {
      return await this.api(ref.repository.host, `projects/${this.project(ref.repository)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(commit)}`, signal, { raw: true })
    } catch (error) {
      if (error instanceof GlabError) return error.failure
      throw error
    }
  }
}

export function apply(ctx, config) {
  ctx.forge.register(new GitLabProvider(glabRunner(config), config.hosts))
}
