// Finish a GitHub branch workflow without handing the agent's sandboxed shell
// the Host's SSH agent or gh login. Only these two fixed operations exist;
// every call asks first and the approved commit is checked again before use.
import './launcher-env.cjs'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-linux-github-handoff'
export const inject = { tools: { required: true }, approval: { required: false } }

export const Config = z.object({
  sshAuthSock: z.string().default('').description('Optional absolute SSH agent socket from settings.json github.sshAuthSock.'),
  timeoutMs: z.natural().default(120000).description('Per git or gh process.'),
  maxChars: z.natural().default(20000).description('Output kept per process; the rest is cut.'),
})

const PUSH = 'github_push'
const PR = 'github_create_pull_request'
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/
const COMMIT = /^[0-9a-f]{40}$/i
const CONTROL = /[\u0000-\u001f\u007f]/
// Approval text escapes control characters, line separators and Unicode
// format characters so the card cannot render differently from what runs.
// The request digest still covers the raw arguments.
const UNSAFE_DISPLAY = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

function shown(value) {
  return value.replace(UNSAFE_DISPLAY, (char) => char === '\r'
    ? '\\r'
    : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function exactArguments(args, keys) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments must be an object')
  for (const key of Object.keys(args)) if (!keys.includes(key)) throw new Error(`unexpected argument: ${key}`)
  return args
}

function repository(value) {
  if (typeof value !== 'string' || !REPOSITORY.test(value)) throw new Error('repository must be owner/repo')
  return value
}

function branch(value, { defaultAllowed = false } = {}) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/.test(value)
    || value.includes('..') || value.includes('@{') || value.endsWith('.')
    || value.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error('branch must be a plain local branch name, not an option or refspec')
  }
  if (!defaultAllowed && ['main', 'master'].includes(value)) throw new Error('branch must not be main or master')
  return value
}

function commit(value) {
  if (typeof value !== 'string' || !COMMIT.test(value)) throw new Error('commit must be a full 40-character SHA')
  return value.toLowerCase()
}

export function validatePush(args) {
  exactArguments(args, ['cwd', 'repository', 'branch', 'commit', 'destination'])
  if (typeof args.cwd !== 'string' || !isAbsolute(args.cwd) || args.cwd.includes('\0')) throw new Error('cwd must be an absolute worktree root')
  const repo = repository(args.repository)
  if (typeof args.destination !== 'string' || args.destination !== args.destination.trim()
    || githubOriginRepository(args.destination) !== repo) {
    throw new Error('destination must be the exact credential-free GitHub SSH push URL for repository')
  }
  return { cwd: args.cwd, repository: repo, branch: branch(args.branch), commit: commit(args.commit), destination: args.destination }
}

export function validatePullRequest(args) {
  exactArguments(args, ['repository', 'base', 'head', 'commit', 'title', 'body'])
  const base = branch(args.base, { defaultAllowed: true })
  const head = branch(args.head)
  if (base === head) throw new Error('base and head must be different')
  if (typeof args.title !== 'string' || args.title.trim() === '' || args.title.length > 256 || CONTROL.test(args.title)) {
    throw new Error('title must be one nonempty line of at most 256 characters')
  }
  // The complete body must fit in the approval card; a truncated middle is not
  // informed review. Larger PRs remain available through the user's normal gh.
  if (typeof args.body !== 'string' || args.body.length > 6000 || args.body.includes('\0')) {
    throw new Error('body must be text of at most 6000 characters')
  }
  return { repository: repository(args.repository), base, head, commit: commit(args.commit), title: args.title, body: args.body }
}

/** Repository named by a credential-free github.com SSH URL, else undefined. */
export function githubOriginRepository(origin) {
  if (typeof origin !== 'string') return undefined
  const value = origin.trim()
  const match = /^git@github\.com:([A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100})$/i.exec(value)
    || /^ssh:\/\/git@github\.com\/([A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100})$/i.exec(value)
  const name = match?.[1].replace(/\.git$/i, '')
  return name && REPOSITORY.test(name) ? name : undefined
}

export function pushArgv(args, { gitDir, destination }) {
  return [
    '--git-dir', gitDir,
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'credential.helper=',
    '-c', 'core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=10',
    // Never execute repository-controlled pre-push code with Host credentials.
    'push', '--no-verify', destination, '--', `${args.commit}:refs/heads/${args.branch}`,
  ]
}

export function pullRequestArgv(args) {
  return [
    'pr', 'create', '--repo', `github.com/${args.repository}`, '--base', args.base, '--head', args.head,
    '--title', args.title, '--body', args.body,
  ]
}

function hostEnv(config) {
  const inherited = config.env ?? process.env
  const allowed = new Set([
    'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
    'GH_CONFIG_DIR', 'SSH_AUTH_SOCK',
  ])
  // Do not inherit Git routing, arbitrary config or token variables. The fixture
  // prefixes exist only when a trusted test caller injects config.env directly.
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) => allowed.has(key)
    || (config.env && /^(?:FAKE_|HANDOFF_)/.test(key))))
  Object.assign(env, {
    NO_COLOR: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10',
    SSH_ASKPASS_REQUIRE: 'never',
    GH_PAGER: 'cat', GH_PROMPT_DISABLED: '1', GH_HOST: 'github.com',
  })
  if (config.sshAuthSock) {
    let stat
    try { stat = statSync(config.sshAuthSock) } catch { throw new Error('configured SSH agent socket is not accessible') }
    if (!stat.isSocket() || stat.uid !== process.getuid()) throw new Error('configured SSH agent must be a socket owned by the current user')
    env.SSH_AUTH_SOCK = config.sshAuthSock
  }
  return env
}

export function run(command, args, { timeoutMs, maxChars, env, signal }) {
  return new Promise((resolve) => {
    const child = execFile(command, args, { timeout: timeoutMs, killSignal: 'SIGKILL', signal, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env }, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      let output = `${stdout}${stderr ? `${stdout ? '\n' : ''}${stderr}` : ''}`
      if (error && typeof error.code !== 'number') output += `${output ? '\n' : ''}${error.message}`
      if (output.length > maxChars) output = `${output.slice(0, maxChars)}\n… (${output.length - maxChars} more characters cut)`
      resolve({ exitCode, output })
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end()
  })
}

function options(config) {
  return { timeoutMs: config.timeoutMs, maxChars: config.maxChars, env: hostEnv(config), signal: config.signal }
}

async function checked(command, args, config, what) {
  const result = await run(command, args, options(config))
  if (result.exitCode !== 0) throw new Error(`${what} failed (exit ${result.exitCode}): ${result.output}`)
  return result.output.trim()
}

function canonical(path, what) {
  try {
    const resolved = realpathSync(path)
    if (!statSync(resolved).isDirectory()) throw new Error('not a directory')
    return resolved
  } catch { throw new Error(`${what} is not an existing directory`) }
}

function unknownOutcome(result, what) {
  return { ...result, output: `${result.output}\n${what} outcome unknown; inspect GitHub before any retry.` }
}

async function remoteCommit(repositoryName, branchName, config) {
  return checked('gh', ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${repositoryName}/branches/${encodeURIComponent(branchName)}`, '--jq', '.commit.sha'], config, 'GitHub remote head check')
}

function frozenGitDir(commonDir, objectFormat) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-github-handoff-'))
  try {
    mkdirSync(join(dir, 'refs'), { recursive: true })
    // Share objects, including any existing alternates chain, but no refs or
    // repository configuration. The exact approved SHA is the only source.
    symlinkSync(join(commonDir, 'objects'), join(dir, 'objects'), 'dir')
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/handoff\n', { mode: 0o600 })
    const extensions = objectFormat === 'sha1' ? '' : `[extensions]\n\tobjectformat = ${objectFormat}\n`
    writeFileSync(join(dir, 'config'), `[core]\n\trepositoryformatversion = ${objectFormat === 'sha1' ? 0 : 1}\n\tbare = true\n${extensions}`, { mode: 0o600 })
    return dir
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

export async function setUpstream(cwd, branchName, config) {
  const name = branch(branchName)
  // A frozen direct-URL push has no origin ref in the source checkout. Write
  // the same two values `git push -u` would, without needing origin/<branch>.
  await checked('git', ['-C', cwd, 'config', '--local', `branch.${name}.remote`, 'origin'], config, 'upstream remote setup')
  await checked('git', ['-C', cwd, 'config', '--local', `branch.${name}.merge`, `refs/heads/${name}`], config, 'upstream merge setup')
}

export async function executePush(args, config) {
  const input = validatePush(args)
  const cwd = canonical(input.cwd, 'cwd')
  const root = await checked('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], config, 'git worktree check')
  if (canonical(root, 'git worktree root') !== cwd) throw new Error('cwd must be the worktree root')
  const current = await checked('git', ['-C', cwd, 'branch', '--show-current'], config, 'git branch check')
  if (current !== input.branch) throw new Error(`current branch does not match the approved branch ${input.branch}`)
  const head = await checked('git', ['-C', cwd, 'rev-parse', '--verify', 'HEAD'], config, 'git commit check')
  if (head.toLowerCase() !== input.commit) throw new Error('current HEAD does not match the approved commit')
  const origins = (await checked('git', ['-C', cwd, 'remote', 'get-url', '--push', '--all', 'origin'], config, 'git origin check')).split('\n').filter(Boolean)
  if (origins.length !== 1 || origins[0] !== input.destination || githubOriginRepository(origins[0]) !== input.repository) {
    throw new Error('origin push URL does not match the approved destination for exactly one GitHub SSH repository')
  }
  const commonDir = canonical(await checked('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], config, 'git common directory check'), 'git common directory')
  const objectFormat = await checked('git', ['-C', cwd, 'rev-parse', '--show-object-format'], config, 'git object format check')
  if (!['sha1', 'sha256'].includes(objectFormat)) throw new Error(`unsupported Git object format ${objectFormat}`)
  const defaultBranch = await checked('gh', ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${input.repository}`, '--jq', '.default_branch'], config, 'GitHub default branch check')
  if (defaultBranch === input.branch) throw new Error(`refusing to push the repository default branch ${defaultBranch}`)
  const gitDir = frozenGitDir(commonDir, objectFormat)
  let result
  try {
    result = await run('git', pushArgv(input, { gitDir, destination: input.destination }), options(config))
  } finally {
    rmSync(gitDir, { recursive: true, force: true })
  }
  if (result.exitCode !== 0) return { ...unknownOutcome(result, 'Push'), repository: input.repository, branch: input.branch, commit: input.commit }
  try {
    const remote = await remoteCommit(input.repository, input.branch, config)
    if (remote.toLowerCase() !== input.commit) {
      result = { ...result, exitCode: 1, output: `${result.output}\nPush returned success, but the remote head is ${remote}, not the approved ${input.commit}. Do not retry automatically.` }
    } else {
      try {
        await setUpstream(cwd, input.branch, config)
      } catch (error) {
        result = { ...result, exitCode: 1, output: `${result.output}\nThe exact commit was pushed and verified, but upstream setup failed: ${error.message}` }
      }
    }
  } catch (error) {
    result = { ...result, exitCode: 1, output: `${result.output}\nPush returned success, but remote verification failed: ${error.message}\nOutcome unknown; inspect GitHub before any retry.` }
  }
  return { ...result, repository: input.repository, branch: input.branch, commit: input.commit }
}

export async function executePullRequest(args, config) {
  const input = validatePullRequest(args)
  const remote = await remoteCommit(input.repository, input.head, config)
  if (remote.toLowerCase() !== input.commit) throw new Error('remote head does not match the approved commit; push again or review the new commit')
  let result = await run('gh', pullRequestArgv(input), options(config))
  if (result.exitCode !== 0) return { ...unknownOutcome(result, 'PR creation'), repository: input.repository, base: input.base, head: input.head, commit: input.commit }
  const match = /https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}\/pull\/([1-9]\d*)/i.exec(result.output)
  const url = match?.[0]
  if (!match || !url.startsWith(`https://github.com/${input.repository}/pull/`)) {
    result = { ...result, exitCode: 1, output: `${result.output}\nPR creation returned an unrecognized URL; outcome unknown. Inspect GitHub before any retry.` }
  } else {
    try {
      const created = await checked('gh', ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${input.repository}/pulls/${match[1]}`, '--jq', '.head.sha'], config, 'created PR head check')
      if (created.toLowerCase() !== input.commit) {
        result = { ...result, exitCode: 1, output: `${result.output}\nPR was created, but its head is now ${created}, not the approved ${input.commit}. Review ${url}; it was not closed or retried automatically.` }
      }
    } catch (error) {
      result = { ...result, exitCode: 1, output: `${result.output}\nPR was created, but its head could not be verified: ${error.message}\nReview ${url}; it was not closed or retried automatically.` }
    }
  }
  return { ...result, repository: input.repository, base: input.base, head: input.head, commit: input.commit }
}

function approvalReason(tool, args) {
  const digest = createHash('sha256').update(JSON.stringify(args)).digest('hex')
  if (tool === PUSH) {
    return `Push with the Host's SSH agent. Destination: ${args.destination}\nRepository: ${args.repository}\nWorktree: ${shown(args.cwd)}\nBranch: ${args.branch}\nCommit: ${args.commit}\nRequest SHA-256: ${digest}`
  }
  return `Create a GitHub pull request with the Host's gh login. Repository: ${args.repository}\nBase: ${args.base}\nHead: ${args.head} at ${args.commit}\nTitle:\n${shown(args.title)}\nBody:\n${shown(args.body)}\nRequest SHA-256: ${digest}`
}

function target(args) {
  return `repository=${String(args?.repository)} branch=${String(args?.branch ?? args?.head)} commit=${String(args?.commit)}`
}

function approvalPolicy(ctx, exec) {
  const session = exec.agent?.session
  if (session === undefined || typeof ctx.approval?.effectivePolicy !== 'function') return undefined
  try { return ctx.approval.effectivePolicy(session) } catch { return undefined }
}

const RESULT_FIELDS = {
  exitCode: { type: 'integer', required: true },
  output: { type: 'string', required: true },
  repository: { type: 'string', required: true },
  commit: { type: 'string', required: true },
}

export function apply(ctx, supplied) {
  const config = { ...Config({}), ...supplied }
  const log = (what, args) => console.error(`[github-handoff] ${what} ${target(args)}`)
  ctx.tools.register(defineTool({
    name: PUSH,
    description: "Push an approved commit of a non-default local branch to its GitHub origin using the Host's SSH agent. This is not an arbitrary shell: the repository, branch and full HEAD SHA are verified, the exact SHA is pushed without force, hooks and prompts are disabled, and every call needs fresh approval. Use after local tests and a commit; never for force-push or branch deletion.",
    parameters: {
      cwd: { type: 'string', required: true, description: 'Absolute repository or linked-worktree root.' },
      repository: { type: 'string', required: true, description: 'GitHub owner/repo; must match the only effective origin push URL.' },
      destination: { type: 'string', required: true, description: 'Exact effective push URL from `git remote get-url --push --all origin`; must be the one credential-free GitHub SSH URL for repository and is shown in the approval.' },
      branch: { type: 'string', required: true, description: 'Current non-default local branch; the approved SHA is pushed to this origin branch without force.' },
      commit: { type: 'string', required: true, description: 'Full current HEAD SHA; this exact commit is pushed and verified remotely.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ...RESULT_FIELDS, branch: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: `${value.repository} ${value.branch} ${value.commit}\n(exit ${value.exitCode})\n${value.output}` }],
    },
    execute: async (args, exec) => {
      const result = await executePush(args, { ...config, signal: exec.signal })
      log(`push exit=${result.exitCode}`, args)
      return result
    },
    presentCall: (args) => ({ card: 'generic', title: `${PUSH} ${args.repository} ${args.branch} ${args.commit}`, rawInput: args }),
  }))
  ctx.tools.register(defineTool({
    name: PR,
    description: "Create a GitHub pull request with the Host's existing gh login. The named remote head must equal the approved full commit SHA before creation and is read back afterward. Title and the complete body (up to 6000 characters) appear in the fresh approval; no body file, merge, or other GitHub operation is available.",
    parameters: {
      repository: { type: 'string', required: true, description: 'GitHub owner/repo.' },
      base: { type: 'string', required: true, description: 'Pull-request base branch, such as main.' },
      head: { type: 'string', required: true, description: 'Already-pushed non-default branch in the same repository.' },
      commit: { type: 'string', required: true, description: 'Full remote head SHA; checked before and after creating the PR.' },
      title: { type: 'string', required: true, description: 'One-line PR title, at most 256 characters.' },
      body: { type: 'string', required: true, description: 'Inline PR body, at most 6000 characters so the approval shows all of it.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ...RESULT_FIELDS, base: { type: 'string', required: true }, head: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: `${value.repository} ${value.base} <- ${value.head} ${value.commit}\n(exit ${value.exitCode})\n${value.output}` }],
    },
    execute: async (args, exec) => {
      const result = await executePullRequest(args, { ...config, signal: exec.signal })
      log(`create-pr exit=${result.exitCode}`, args)
      return result
    },
    presentCall: (args) => ({ card: 'generic', title: `${PR} ${args.repository} ${args.base} <- ${args.head}`, rawInput: args }),
  }))
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (![PUSH, PR].includes(exec.name)) return next()
    try {
      if (exec.name === PUSH) validatePush(exec.arguments)
      else validatePullRequest(exec.arguments)
    } catch (error) {
      log('refused', exec.arguments)
      return { kind: 'deny', reason: `GitHub handoff input refused: ${error.message}` }
    }
    const policy = approvalPolicy(ctx, exec)
    if (policy !== 'ask') {
      log('approval-unavailable', exec.arguments)
      return { kind: 'deny', reason: policy === 'never'
        ? `${exec.name} changes GitHub and needs fresh approval, but approval prompts are off for this agent. Use the main agent in a preset that asks, such as Workspace Write; it was refused automatically and the user was not asked.`
        : `${exec.name} changes GitHub and needs fresh approval, but the approval policy for this call is unavailable. It was refused automatically and no approval was requested.` }
    }
    log('asked', exec.arguments)
    return { kind: 'ask', reason: approvalReason(exec.name, exec.arguments) }
  })
}
