#!/usr/bin/env node
// Real-account checks for a tested dsh release, run on your own machine:
// GitHub and GitLab through your gh and glab logins, one short prompt to your
// default model, one Grafana read. The end-to-end suites answer these from
// fakes; this checks that the real services still answer the same way.
// Read-only apart from the prompt, which costs a fraction of a cent.
//   node pipeline/live-check.mjs [--candidate <version>]
// It loads nothing from node_modules: it reads your keyring, and the watcher
// runs it only after checking these files match origin/main (LIVE_CHECK_FILES
// in watch.mjs). The candidate's GitHub query is read from its npm tarball as
// text and sent only if it is the read-only lookup this check expects.
// Optional ~/.config/dsh-linux/live-check.json:
//   { "github": { "owner": "o", "name": "r", "branch": "main" },
//     "gitlab": { "host": "gitlab.example.com", "project": "group/app", "branch": "main" } }
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { SecretTool } from '../plugins/src/secret-tool.js'

const repo = resolve(import.meta.dirname, '..')
const { PROVIDERS, grafanaUrl, readSettings } = createRequire(import.meta.url)('../plugins/src/settings.cjs')

export const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/
// README: the GitLab provider serves hosts glab 1.122 or later is signed in to.
export const MIN_GLAB = '1.122.0'
// Upstream's head-branch lookup asks for this many merge requests.
const HEAD_LOOKUP = 20
// Kept here, not read from node_modules, so nothing outside reviewed code can
// redirect your key. Other providers are reported as skipped.
const CHAT_COMPLETIONS = { openrouter: 'https://openrouter.ai/api/v1' }
const TIMEOUT = 30_000

const pass = (name, detail) => ({ name, status: 'pass', detail })
const fail = (name, detail) => ({ name, status: 'fail', detail })
const skip = (name, detail) => ({ name, status: 'skip', detail })
const firstLine = (text) => String(text ?? '').trim().split(/[\r\n]/)[0].slice(0, 160)
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]
  return false
}
const parse = (stdout) => { try { return JSON.parse(stdout) } catch { return undefined } }
// A header value: printable ASCII, no spaces or line breaks.
const headerSafe = (value) => /^[\x21-\x7e]+$/.test(value)
// An error thrown before or during a request may quote the header; name the kind only.
const requestError = (error) => error?.cause?.code ?? error?.name ?? 'request failed'

export function run(cmd, args) {
  return new Promise((done) => {
    execFile(cmd, args, { timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error?.code === 'ENOENT') done({ code: 127, stdout: '', stderr: `${cmd} not found` })
      else done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr: stderr || (error && typeof error.code !== 'number' ? error.message : '') })
    })
  })
}

// Only upstream's read-only lookup, with its three variables, is ever sent with your gh login.
export function headQuery(source) {
  const m = /const HEAD_QUERY = `([^`]*)`/.exec(source)
  if (!m) throw new Error('HEAD_QUERY not found in the GitHub provider')
  const query = m[1]
  if (!/^\s*query\s*\(\s*\$owner:\s*String!,\s*\$name:\s*String!,\s*\$branch:\s*String!\s*\)\s*\{/.test(query) || /\b(mutation|subscription)\b/.test(query)) {
    throw new Error('the candidate\'s HEAD_QUERY is not the read-only lookup this check sends')
  }
  return query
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
  // The fields upstream's findByHead parses.
  const shaped = settings && (settings.default_branch === null || typeof settings.default_branch === 'string')
    && Array.isArray(listing) && listing.every((m) => Number.isInteger(m?.iid) && Number.isInteger(m.source_project_id) && Number.isInteger(m.target_project_id))
  if (!shaped) return fail('GitLab', 'the head-branch lookup answered in a shape the provider does not parse')
  return pass('GitLab', `${project} ${branch}: ${plural(listing.length, 'open merge request')}`)
}

export async function checkModel({ fetch, model, key, keyError, baseUrl }) {
  const credential = PROVIDERS.find((p) => p.defaultModel.provider === model?.provider)?.credential
  if (!baseUrl) return skip('Model', `${model?.provider ?? 'no default model'}: only ${Object.keys(CHAT_COMPLETIONS).join(', ')} is checked`)
  if (keyError) return fail('Model', `keyring lookup of ${credential ?? 'the API key'} failed (locked or unavailable)`)
  if (!key) return fail('Model', `no ${credential ?? 'API key'} in the keyring`)
  if (!headerSafe(key)) return fail('Model', `the stored ${credential ?? 'API key'} has characters a request header cannot carry`)
  const label = `${model.provider} ${model.model}`
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], max_tokens: 8 }),
      signal: AbortSignal.timeout(TIMEOUT),
    })
    const body = await res.json().catch(() => undefined)
    if (!res.ok) return fail('Model', `${label}: HTTP ${res.status}${body?.error?.message ? ` ${firstLine(String(body.error.message).replaceAll(key, '[key]'))}` : ''}`)
    if (!Array.isArray(body?.choices) || !body.choices.length) return fail('Model', `${label}: no choices in the reply`)
    return pass('Model', `${label} answered`)
  } catch (error) {
    return fail('Model', `${label}: ${requestError(error)}`)
  }
}

export async function checkGrafana({ fetch, url, token, tokenError }) {
  if (!url) return skip('Grafana', 'no grafanaUrl in settings')
  if (tokenError) return fail('Grafana', 'keyring lookup of GRAFANA_MCP_TOKEN failed (locked or unavailable)')
  if (!token) return fail('Grafana', 'no GRAFANA_MCP_TOKEN in the keyring')
  if (!headerSafe(token)) return fail('Grafana', 'the stored GRAFANA_MCP_TOKEN has characters a request header cannot carry')
  const host = new URL(url).host
  try {
    const res = await fetch(`${url}/api/search?limit=1`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) })
    if (!res.ok) return fail('Grafana', `${host} search: HTTP ${res.status}`)
    const body = await res.json().catch(() => undefined)
    return Array.isArray(body) ? pass('Grafana', `${host} search answered`) : fail('Grafana', `${host} search: not a list`)
  } catch (error) {
    return fail('Grafana', `${host} search: ${requestError(error)}`)
  }
}

// The candidate's GitHub provider, unpacked from npm without running anything.
function candidateQuery(version) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-live-check-'))
  try {
    const npmCli = join(repo, 'vendor', process.arch === 'arm64' ? 'arm64' : 'x64', 'node/lib/node_modules/npm/bin/npm-cli.js')
    const packed = spawnSync(process.execPath, [npmCli, 'pack', `@deepseek-ai/dsh-experimental-forge-github@${version}`, '--pack-destination', dir, '--loglevel=error', '--ignore-scripts'], { encoding: 'utf8', timeout: 120_000 })
    const file = packed.stdout.trim().split('\n').at(-1)
    if (packed.status !== 0 || !file) throw new Error(`npm pack failed: ${firstLine(packed.stderr) || `exit ${packed.status ?? packed.signal}`}`)
    const untar = spawnSync('tar', ['-xzf', join(dir, file), '-C', dir, 'package/lib/index.js'])
    if (untar.status !== 0) throw new Error('the GitHub provider tarball has no lib/index.js')
    return headQuery(readFileSync(join(dir, 'package/lib/index.js'), 'utf8'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

export async function liveChecks({ version }) {
  if (!VERSION.test(version ?? '')) throw new Error(`unexpected dsh version ${JSON.stringify(version)}`)
  const settings = readSettings()
  const configPath = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dsh-linux/live-check.json')
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {}
  const keyring = new SecretTool()
  // A lookup that fails (locked keyring, no service) is reported as such, not as a missing key.
  const secret = async (name) => {
    if (!name) return {}
    try { return { value: (await keyring.lookup('ref', name))?.trim() } } catch { return { error: true } }
  }
  const model = settings.defaultModel
  const credential = PROVIDERS.find((p) => p.defaultModel.provider === model?.provider)?.credential
  const key = await secret(credential)
  const token = await secret('GRAFANA_MCP_TOKEN')
  let query
  try { query = candidateQuery(version) } catch (error) { query = error }
  return [
    query instanceof Error ? fail('GitHub', firstLine(query.message)) : await checkGitHub({ run, query, repo: config.github ?? { owner: 'gengwg', name: 'dsh-linux', branch: 'main' } }),
    await checkGitLab({ run, gitlab: config.gitlab }),
    await checkModel({ fetch, model, key: key.value, keyError: key.error, baseUrl: CHAT_COMPLETIONS[model?.provider] }),
    await checkGrafana({ fetch, url: grafanaUrl(settings.grafanaUrl), token: token.value, tokenError: token.error }),
  ]
}

if (import.meta.main) {
  const { values: opt } = parseArgs({ options: { candidate: { type: 'string' } } })
  const version = opt.candidate ?? JSON.parse(readFileSync(join(repo, 'runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
  const results = await liveChecks({ version })
  for (const r of results) console.log(`${r.status.padEnd(4)} ${r.name}: ${r.detail}`)
  process.exit(results.some((r) => r.status === 'fail') ? 1 : 0)
}
