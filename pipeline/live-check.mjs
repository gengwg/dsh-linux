#!/usr/bin/env node
// Real-account checks for a tested dsh release, run on your own machine:
// GitHub and GitLab through your gh and glab logins, one short prompt to your
// default model, one Grafana read. The end-to-end suites answer these from
// fakes; this checks that the real services still answer the same way.
// Read-only apart from the prompt, which costs a fraction of a cent.
//   node pipeline/live-check.mjs [--candidate <version>]
// The candidate's code never runs here: the GitHub query is read from its npm
// tarball as text. Optional ~/.config/dsh-linux/live-check.json:
//   { "github": { "owner": "o", "name": "r", "branch": "main" },
//     "gitlab": { "host": "gitlab.example.com", "project": "group/app", "branch": "main" } }
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const repo = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { PROVIDERS, readSettings } = require('../plugins/src/settings.cjs')

export const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/
// README: the GitLab provider serves hosts glab 1.122 or later is signed in to.
export const MIN_GLAB = '1.122.0'
// Upstream's head-branch lookup asks for this many merge requests.
const HEAD_LOOKUP = 20
const TIMEOUT = 30_000

const pass = (name, detail) => ({ name, status: 'pass', detail })
const fail = (name, detail) => ({ name, status: 'fail', detail })
const skip = (name, detail) => ({ name, status: 'skip', detail })
const firstLine = (text) => String(text ?? '').trim().split('\n')[0].slice(0, 160)
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]
  return false
}
const parse = (stdout) => { try { return JSON.parse(stdout) } catch { return undefined } }

export function run(cmd, args) {
  return new Promise((done) => {
    execFile(cmd, args, { timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error?.code === 'ENOENT') done({ code: 127, stdout: '', stderr: `${cmd} not found` })
      else done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr: stderr || (error && typeof error.code !== 'number' ? error.message : '') })
    })
  })
}

export function headQuery(source) {
  const m = /const HEAD_QUERY = `([^`]*)`/.exec(source)
  if (!m) throw new Error('HEAD_QUERY not found in the GitHub provider')
  return m[1]
}

export async function checkGitHub({ run, query, repo: { owner, name, branch }, host = 'github.com' }) {
  const auth = await run('gh', ['auth', 'status', '--hostname', host])
  if (auth.code !== 0) return fail('GitHub', `gh is not signed in to ${host}: ${firstLine(auth.stderr || auth.stdout)}`)
  const r = await run('gh', ['api', 'graphql', '--hostname', host, '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `branch=${branch}`])
  const body = parse(r.stdout)
  if (body?.errors?.length) return fail('GitHub', `GraphQL: ${firstLine(body.errors[0].message)}`)
  if (r.code !== 0 || !body) return fail('GitHub', firstLine(r.stderr || r.stdout) || `gh exit ${r.code}`)
  const repository = body.data?.repository
  const nodes = repository?.pullRequests?.nodes
  const shaped = Array.isArray(nodes) && nodes.every((n) => Number.isInteger(n?.number) && typeof n.isCrossRepository === 'boolean')
    && (repository.defaultBranchRef === null || typeof repository.defaultBranchRef?.name === 'string')
  if (!shaped) return fail('GitHub', 'the head-branch lookup answered in a shape the provider does not parse')
  return pass('GitHub', `${owner}/${name} ${branch}: ${plural(nodes.length, 'open pull request')}`)
}

export async function checkGitLab({ run, gitlab }) {
  if (!gitlab?.host || !gitlab?.project) return skip('GitLab', 'no gitlab project in live-check.json')
  const { host, project, branch = 'main' } = gitlab
  const version = /(\d+\.\d+\.\d+)/.exec((await run('glab', ['--version'])).stdout)?.[1]
  if (!version) return fail('GitLab', 'glab is not installed')
  if (older(version, MIN_GLAB)) return fail('GitLab', `glab ${version} is older than ${MIN_GLAB}, which the GitLab provider needs`)
  const auth = await run('glab', ['auth', 'status', '--hostname', host])
  if (auth.code !== 0) return fail('GitLab', `glab is not signed in to ${host}: ${firstLine(auth.stderr || auth.stdout)}`)
  const p = encodeURIComponent(project)
  const api = async (path) => {
    const r = await run('glab', ['api', '--hostname', host, path])
    return r.code === 0 ? parse(r.stdout) : { failed: firstLine(r.stderr || r.stdout) || `glab exit ${r.code}` }
  }
  const [settings, listing] = await Promise.all([api(`projects/${p}`), api(`projects/${p}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}&order_by=created_at&sort=desc&per_page=${HEAD_LOOKUP}`)])
  for (const r of [settings, listing]) if (r?.failed) return fail('GitLab', r.failed)
  const shaped = settings && (settings.default_branch === null || typeof settings.default_branch === 'string')
    && Array.isArray(listing) && listing.every((m) => Number.isInteger(m?.iid) && typeof m.web_url === 'string' && typeof m.source_branch === 'string' && typeof m.sha === 'string')
  if (!shaped) return fail('GitLab', 'the head-branch lookup answered in a shape the provider does not parse')
  return pass('GitLab', `${project} ${branch}: ${plural(listing.length, 'open merge request')}`)
}

export async function checkModel({ fetch, model, key, baseUrl }) {
  const credential = PROVIDERS.find((p) => p.defaultModel.provider === model?.provider)?.credential
  if (!baseUrl) return skip('Model', `${model?.provider ?? 'no default model'}: only OpenAI-compatible providers in pi-ai's catalog are checked`)
  if (!key) return fail('Model', `no ${credential ?? 'API key'} in the keyring`)
  const scrub = (text) => String(text ?? '').replaceAll(key, '[key]').slice(0, 160)
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], max_tokens: 8 }),
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const body = await res.json().catch(() => undefined)
    if (!res.ok) return fail('Model', `${model.provider} ${model.model}: HTTP ${res.status}${body?.error?.message ? ` ${scrub(body.error.message)}` : ''}`)
    if (!Array.isArray(body?.choices) || !body.choices.length) return fail('Model', `${model.provider} ${model.model}: no choices in the reply`)
    return pass('Model', `${model.provider} ${model.model} answered`)
  } catch (error) {
    return fail('Model', `${model.provider} ${model.model}: ${scrub(error.message)}`)
  }
}

export async function checkGrafana({ fetch, url, token }) {
  if (!url) return skip('Grafana', 'no grafanaUrl in settings')
  if (!token) return fail('Grafana', 'no GRAFANA_MCP_TOKEN in the keyring')
  const host = new URL(url).host
  try {
    const res = await fetch(`${url}/api/search?limit=1`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) })
    if (!res.ok) return fail('Grafana', `${host} search: HTTP ${res.status}`)
    const body = await res.json().catch(() => undefined)
    return Array.isArray(body) ? pass('Grafana', `${host} search answered`) : fail('Grafana', `${host} search: not a list`)
  } catch (error) {
    return fail('Grafana', `${host} search: ${firstLine(error.message)}`)
  }
}

// The watcher runs from a checkout other sessions may switch to unreviewed
// branches; code that reads your keyring runs only from reviewed main.
export function reviewedCheckout(dir) {
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()
  if (branch !== 'main') return { ok: false, detail: `the checkout is on ${branch || 'no branch'}, not main` }
  if (git('status', '--porcelain', '--untracked-files=no').stdout.trim()) return { ok: false, detail: 'the checkout has uncommitted changes' }
  if (git('merge-base', '--is-ancestor', 'HEAD', 'origin/main').status !== 0) return { ok: false, detail: 'the checkout HEAD is not on origin/main' }
  return { ok: true }
}

// The candidate's GitHub provider, unpacked from npm without running anything.
function candidateQuery(version) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-live-check-'))
  try {
    const npmCli = join(repo, 'vendor', process.arch === 'arm64' ? 'arm64' : 'x64', 'node/lib/node_modules/npm/bin/npm-cli.js')
    const packed = spawnSync(process.execPath, [npmCli, 'pack', `@deepseek-ai/dsh-experimental-forge-github@${version}`, '--pack-destination', dir, '--silent', '--ignore-scripts'], { encoding: 'utf8', timeout: 120_000 })
    const file = packed.stdout.trim().split('\n').at(-1)
    if (packed.status !== 0 || !file) throw new Error(`npm pack failed: ${firstLine(packed.stderr)}`)
    const untar = spawnSync('tar', ['-xzf', join(dir, file), '-C', dir, 'package/lib/index.js'])
    if (untar.status !== 0) throw new Error('the GitHub provider tarball has no lib/index.js')
    return headQuery(readFileSync(join(dir, 'package/lib/index.js'), 'utf8'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// The base URL pi-ai uses for this model, when it speaks the OpenAI API.
function modelBaseUrl(model) {
  const file = join(repo, 'runtime/node_modules/@earendil-works/pi-ai/dist/providers/data', `${model?.provider}.json`)
  if (!model?.provider || !/^[a-z0-9-]+$/.test(model.provider) || !existsSync(file)) return undefined
  const find = (node) => {
    if (!node || typeof node !== 'object') return undefined
    if (node.id === model.model && typeof node.baseUrl === 'string') return node
    for (const v of Object.values(node)) { const f = find(v); if (f) return f }
    return undefined
  }
  const entry = find(JSON.parse(readFileSync(file, 'utf8')))
  return entry?.api === 'openai-completions' ? entry.baseUrl.replace(/\/+$/, '') : undefined
}

export async function liveChecks({ version }) {
  if (!VERSION.test(version ?? '')) throw new Error(`unexpected dsh version ${JSON.stringify(version)}`)
  const { SecretTool } = await import('../plugins/src/keyring.js')
  const { grafanaUrl } = await import('../plugins/src/context.js')
  const settings = readSettings()
  const configPath = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dsh-linux/live-check.json')
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {}
  const keyring = new SecretTool()
  const secret = (name) => (name ? keyring.lookup('ref', name).catch(() => undefined) : undefined)
  const model = settings.defaultModel
  const credential = PROVIDERS.find((p) => p.defaultModel.provider === model?.provider)?.credential
  let query
  try { query = candidateQuery(version) } catch (error) { query = error }
  return [
    query instanceof Error ? fail('GitHub', firstLine(query.message)) : await checkGitHub({ run, query, repo: config.github ?? { owner: 'gengwg', name: 'dsh-linux', branch: 'main' } }),
    await checkGitLab({ run, gitlab: config.gitlab }),
    await checkModel({ fetch, model, key: await secret(credential), baseUrl: modelBaseUrl(model) }),
    await checkGrafana({ fetch, url: grafanaUrl(settings.grafanaUrl), token: await secret('GRAFANA_MCP_TOKEN') }),
  ]
}

export function summary(version, results) {
  const failed = results.filter((r) => r.status === 'fail')
  return {
    urgency: failed.length ? 'critical' : 'normal',
    title: `DSH for Linux: real-account check for dsh ${version} ${failed.length ? 'failed' : 'passed'}`,
    body: results.map((r) => `${r.status}: ${r.name}: ${r.detail}`).join('\n'),
  }
}

if (import.meta.main) {
  const { values: opt } = parseArgs({ options: { candidate: { type: 'string' } } })
  const version = opt.candidate ?? JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
  const results = await liveChecks({ version })
  for (const r of results) console.log(`${r.status.padEnd(4)} ${r.name}: ${r.detail}`)
  process.exit(results.some((r) => r.status === 'fail') ? 1 : 0)
}
