// Read-only diagnostics on the on-call hosts named in settings.json, for the
// On-call mode. The command sandbox hides ~/.ssh and the ssh-agent in every
// mode, so this tool runs ssh from the dsh host instead. A command runs without
// asking only when it is provably a read: one program from a fixed list, its
// output piped into text filters at most. Everything else asks; the approval
// card can remember a choice for this Session only, never persistently.
import { execFile } from 'node:child_process'
import { posix } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import settings from './settings.cjs'

export const name = 'dsh-linux-oncall-hosts'
export const inject = ['tools']

export const Config = z.object({
  hosts: z.array(z.string()).default([]).description('ssh host names this tool may reach, from settings.json oncall.hosts.'),
  timeoutMs: z.natural().default(60000).description('Per call.'),
  maxChars: z.natural().default(20000).description('Output kept per call; the rest is cut.'),
})

export const { isHostName } = settings
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']

/** POSIX single-quoting: the shell reads it back as exactly `s`. */
const shq = (s) => `'${s.replaceAll("'", `'\\''`)}'`

/** The arguments after `ssh`. A target is reached by running ssh again on the host. */
export function sshArgv({ host, target, command }) {
  const remote = target === undefined ? command : `ssh ${SSH_OPTIONS.join(' ')} ${target} -- ${shq(command)}`
  return [...SSH_OPTIONS, host, '--', remote]
}

const REDIRECTS = new Set(['2>/dev/null', '2>&1'])
// Unquoted, these start an expansion, a redirect, another command or a glob.
const SPECIAL = new Set([';', '&', '$', '`', '<', '>', '(', ')', '{', '}', '*', '?', '\\', '\n', '\r'])

/** Pipeline stages of words, or a reason the command is not a plain pipeline. */
function parse(command) {
  const stages = [[]]
  let word = null
  let raw = ''
  let special = false
  let quote = null
  const end = () => {
    if (word === null) return null
    if (!REDIRECTS.has(raw)) {
      if (special) return 'it uses shell syntax beyond a pipe into a text filter'
      stages.at(-1).push(word)
    }
    word = null; raw = ''; special = false
    return null
  }
  for (const ch of command) {
    // A backslash means different things to different remote shells (fish
    // escapes inside single quotes), so it always asks.
    if (ch === '\\') return { why: 'it uses a backslash' }
    if (quote === "'") {
      if (ch === "'") quote = null
      else word += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '$' || ch === '`' || ch === '\\') return { why: 'it expands something inside double quotes' }
      else word += ch
      continue
    }
    if (ch === ' ' || ch === '\t') {
      const why = end()
      if (why) return { why }
      continue
    }
    if (ch === '|') {
      const why = end()
      if (why) return { why }
      if (stages.at(-1).length === 0) return { why: 'it is not a simple pipeline' }
      stages.push([])
      continue
    }
    word ??= ''
    raw += ch
    if (ch === "'" || ch === '"') { quote = ch; continue }
    if (SPECIAL.has(ch)) special = true
    word += ch
  }
  if (quote) return { why: 'a quote is not closed' }
  const why = end()
  if (why) return { why }
  if (stages.some((s) => s.length === 0)) return { why: 'it is not a simple pipeline' }
  return { stages }
}

// Each program is an exact allowlist: which subcommand (always the word right
// after the program), which flags (exact spellings, so no abbreviations), which
// flags take a value and what that value may be, and what positional words may
// be. Anything not listed asks. A denylist of bad flags does not work here: real
// CLIs accept abbreviated long options, attached values and subcommand prefixes.
const NUM = /^\d{1,6}$/
const UNIT = /^[A-Za-z0-9][A-Za-z0-9:_.@-]{0,254}$/
const IFACE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,30}$/
const K8S = /^[A-Za-z0-9]([A-Za-z0-9._\/-]*[A-Za-z0-9])?$/
const ABS = /^\/[A-Za-z0-9._\/-]*$/
const re = (r) => (v) => r.test(v)
const any = () => true

// Files a read may name: exact /proc entries, sysfs attributes, logs. /proc/<pid>/
// root, cwd, fd and friends lead anywhere, so only named per-process files.
const PROC_FILES = new Set(['meminfo', 'loadavg', 'uptime', 'cpuinfo', 'mounts', 'mdstat', 'interrupts', 'version', 'diskstats', 'vmstat', 'zoneinfo', 'buddyinfo', 'swaps', 'partitions', 'stat', 'pressure/cpu', 'pressure/memory', 'pressure/io', 'net/dev', 'net/snmp', 'net/sockstat', 'net/netstat'])
const isPlainPath = (p) => posix.normalize(p) === p && !p.split('/').includes('..')
function readablePath(p) {
  if (!/^\/[A-Za-z0-9._:\/@+-]+$/.test(p) || !isPlainPath(p)) return false
  if (p.startsWith('/var/log/')) return true
  if (/^\/sys\/(?:class|devices|block|bus|module|fs\/cgroup)\//.test(p)) return true
  const proc = p.match(/^\/proc\/(.+)$/)?.[1]
  if (proc === undefined) return false
  return PROC_FILES.has(proc) || /^net\/bonding\/[A-Za-z0-9._-]+$/.test(proc) || /^sys\/[a-z0-9_\/.-]+$/.test(proc) || /^(?:\d+|self)\/(?:status|limits|stat|oom_score|oom_score_adj)$/.test(proc)
}

const FILE_READER = { positional: readablePath, minPos: 1, maxPos: 8 }
const PROGRAM = /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,63}$/
const ACCOUNT = /^(?:[a-z_][a-z0-9_.-]{0,31}|\d{1,10})$/

const READ = {
  uptime: { flags: ['-p', '-s'] },
  free: { flags: ['-b', '-k', '-m', '-g', '-h', '-t', '-w'] },
  // Login sessions: no file or user arguments, which would point them at other data.
  who: { flags: ['-a', '-b', '-H', '-q', '-r', '-u'] },
  w: { flags: ['-h', '-s', '-i', '-f', '-o', '-u'] },
  last: { flags: ['-F', '-w', '-x', '-i', '-a'], valued: { '-n': re(NUM) }, positional: (a) => a === 'reboot' || a === 'shutdown', maxPos: 1 },
  // Account lookups: passwd and group only, never shadow or gshadow.
  id: { clusters: /^-[ugGnr]+$/, positional: re(ACCOUNT), maxPos: 1 },
  getent: { subs: { passwd: { positional: re(ACCOUNT), maxPos: 1 }, group: { positional: re(ACCOUNT), maxPos: 1 } } },
  df: { flags: ['-h', '-H', '-T', '-i', '-l', '-P', '-a'], positional: re(ABS), maxPos: 8 },
  du: { flags: ['-s', '-h', '-x', '-c', '-a', '-sh', '-hs'], valued: { '-d': re(NUM), '--max-depth': re(NUM) }, positional: re(ABS), maxPos: 8 },
  lsblk: { flags: ['-a', '-f', '-l', '-p', '-m', '-t', '-b', '-d'] },
  ip: { custom: (args) => {
    let i = 0
    while (['-br', '-brief', '-4', '-6', '-s', '-d'].includes(args[i])) i++
    if (!['addr', 'link', 'route', 'neigh'].includes(args[i++])) return false
    if (args[i] === 'show') i++
    if (args[i] === 'dev' && IFACE.test(args[i + 1] ?? '')) i += 2
    return i === args.length
  } },
  ss: { clusters: /^-[tulnpas46xwiemoH]+$/ },
  journalctl: {
    flags: ['-k', '--dmesg', '-b', '--user', '--no-pager', '-r', '--reverse', '-x', '-q', '--quiet', '--utc', '-a', '--all', '--no-hostname', '--list-boots'],
    valued: {
      '-u': re(UNIT), '--unit': re(UNIT), '--user-unit': re(UNIT), '-n': re(NUM), '--lines': re(NUM), '--since': re(/^[A-Za-z0-9 :+.-]{1,40}$/), '--until': re(/^[A-Za-z0-9 :+.-]{1,40}$/),
      '-p': re(/^[a-z0-9.]{1,20}$/), '--priority': re(/^[a-z0-9.]{1,20}$/), '-o': re(/^(?:short|short-iso|short-precise|short-monotonic|cat|json|verbose)$/),
      '--output': re(/^(?:short|short-iso|short-precise|short-monotonic|cat|json|verbose)$/), '-g': any, '--grep': any, '-t': re(UNIT), '--identifier': re(UNIT), '--boot': re(/^-?\d{1,4}$/),
    },
  },
  dmesg: { flags: ['-T', '-H', '-x', '-k', '-t', '-d', '-e', '--ctime', '--human', '--decode', '--kernel', '--nopager'], valued: { '-l': re(/^[a-z,]{1,60}$/), '--level': re(/^[a-z,]{1,60}$/), '-f': re(/^[a-z,]{1,60}$/), '--facility': re(/^[a-z,]{1,60}$/) } },
  systemctl: {
    // A value-less switch may come before the verb; a valued one could swallow it.
    lead: ['--user'],
    flags: ['--failed', '--no-pager'],
    subs: Object.fromEntries(['status', 'list-units', 'list-timers', 'is-active', 'is-failed', 'is-enabled'].map((sub) => [sub, {
      flags: ['--no-pager', '--user', '-l', '--full', '--all', '-a', '--failed', '--plain', '--no-legend'],
      valued: { '-n': re(NUM), '--lines': re(NUM), '--state': re(/^[a-z,-]{1,60}$/), '--type': re(/^[a-z,]{1,60}$/) },
      positional: re(UNIT), maxPos: 8,
    }]).concat([['show', { custom: (args) => args.some((a) => a === '-p' || a.startsWith('--property')) && fits(SHOW, args) }]])),
  },
  'nvidia-smi': {
    flags: ['-q', '--query', '-L', '--list-gpus', '-x', '--xml-format'],
    valued: { '-d': re(/^[A-Z_,]{1,80}$/), '--display': re(/^[A-Z_,]{1,80}$/), '-i': re(/^[0-9a-fA-F:.,]{1,40}$/), '--id': re(/^[0-9a-fA-F:.,]{1,40}$/), '--query-gpu': re(/^[a-z_.,]{1,400}$/), '--query-compute-apps': re(/^[a-z_.,]{1,400}$/), '--format': re(/^[a-z,]{1,40}$/) },
    subs: { topo: { flags: ['-m'], minFlags: 1 }, nvlink: { flags: ['-s', '--status'], minFlags: 1 } },
  },
  crictl: { subs: {
    ps: { flags: ['-a', '--all', '-q', '--quiet'], valued: { '--name': re(K8S), '--pod': re(K8S) } },
    pods: { flags: ['-q', '--quiet'], valued: { '--name': re(K8S), '--namespace': re(K8S) } },
    images: { flags: ['-q', '--quiet'] },
    stats: { flags: ['-a', '--all'] },
    version: {},
    logs: { valued: { '--tail': re(NUM), '--since': re(/^\d{1,6}[smh]$/) }, flags: ['-t', '--timestamps'], positional: re(K8S), minPos: 1, maxPos: 1 },
  } },
  kubectl: { custom: (args) => {
    // Global options before the verb only in --opt=value form, so none can swallow the verb.
    let i = 0
    while (i < args.length && /^--(?:context|kubeconfig|namespace)=/.test(args[i])) i++
    return fits(KUBECTL, [...args.slice(i), ...args.slice(0, i)])
  } },
  // Is a tool installed: names only. `command` without -v/-V would run the program.
  which: { flags: ['-a'], positional: re(PROGRAM), minPos: 1, maxPos: 16 },
  command: { custom: (args) => ['-v', '-V'].includes(args[0]) && args.length > 1 && args.slice(1).every((a) => PROGRAM.test(a)) },
  // Display only: a bare MMDDhhmm positional, -s/--set set the clock; -f and -r read a named file.
  date: { flags: ['-u', '--utc', '--universal', '-R', '--rfc-email'], clusters: /^(?:-I|--iso-8601(?:=)?)(?:date|hours|minutes|seconds|ns)?$/, valued: { '-d': re(/^[A-Za-z0-9 :+@.-]{1,40}$/), '--date': re(/^[A-Za-z0-9 :+@.-]{1,40}$/) }, positional: re(/^\+[A-Za-z0-9%:_ .,/-]{0,60}$/), maxPos: 1 },
  cat: FILE_READER,
  head: { ...FILE_READER, valued: { '-n': re(NUM), '-c': re(NUM) } },
  tail: { ...FILE_READER, valued: { '-n': re(NUM), '-c': re(NUM) } },
}
const KUBECTL = { subs: Object.fromEntries(['get', 'describe', 'logs', 'top', 'events', 'version', 'api-resources'].map((sub) => [sub, {
    flags: ['-A', '--all-namespaces', '--show-labels', '--no-headers', '-p', '--previous', '--timestamps', '--all-containers'],
    valued: {
      '-n': re(K8S), '--namespace': re(K8S), '-o': re(/^(?:wide|name|yaml|json|jsonpath=.{1,300}|custom-columns=.{1,300})$/), '--output': re(/^(?:wide|name|yaml|json|jsonpath=.{1,300}|custom-columns=.{1,300})$/),
      '-l': re(/^[A-Za-z0-9._\/=!,-]{1,200}$/), '--selector': re(/^[A-Za-z0-9._\/=!,-]{1,200}$/), '--field-selector': re(/^[A-Za-z0-9._\/=!,-]{1,200}$/),
      '--tail': re(NUM), '--since': re(/^\d{1,6}[smh]$/), '-c': re(K8S), '--container': re(K8S), '--sort-by': re(/^[A-Za-z0-9.\[\]{}]{1,100}$/),
      '--context': re(/^[A-Za-z0-9@._:-]{1,200}$/),
      // Only a kubeconfig in a home's .kube folder: any other file, such as one in /tmp, could name an exec credential plugin.
      '--kubeconfig': (p) => /^(?:~|\/root|\/home\/[A-Za-z0-9._-]+)\/\.kube\/[A-Za-z0-9._\/-]+$/.test(p) && isPlainPath(p),
    },
    positional: (w) => K8S.test(w) && !/secret/i.test(w), maxPos: 4,
  }])) }

// Named properties only: a bare `show` prints Environment= and ExecStart=, which can hold tokens.
const unitProps = (v) => v.split(',').every((p) => /^[A-Za-z]{1,60}$/.test(p) && !/Environment|Credential|^Exec(?!Main)/.test(p))
const SHOW = { flags: ['--no-pager', '--user', '--value'], valued: { '-p': unitProps, '--property': unitProps }, positional: re(UNIT), maxPos: 8 }

// After a pipe: text filters that read the pipe. Exact flags, no long options, no file names.
const FILTERS = {
  grep: { clusters: /^-[ivcnEFwxohsH]+$/, valued: { '-m': re(NUM), '-A': re(NUM), '-B': re(NUM), '-C': re(NUM) }, attached: true, positional: any, minPos: 1, maxPos: 1 },
  head: { valued: { '-n': re(NUM), '-c': re(NUM) }, attached: true, clusters: /^-\d{1,6}$/ },
  tail: { valued: { '-n': re(NUM), '-c': re(NUM) }, attached: true, clusters: /^-\d{1,6}$/ },
  wc: { flags: ['-l', '-c', '-w', '-m', '-L'] },
  sort: { clusters: /^-[nrufhbVM]+$/, valued: { '-k': re(/^\d{1,3}(?:\.\d{1,3})?[a-zA-Z]{0,3}(?:,\d{1,3}(?:\.\d{1,3})?[a-zA-Z]{0,3})?$/), '-t': re(/^[^-]$/) }, attached: true },
  uniq: { flags: ['-c', '-d', '-u', '-i'], valued: { '-f': re(NUM), '-s': re(NUM) } },
}

/** Whether `args` fit `spec` exactly. */
function fits(spec, args) {
  if (spec.custom) return spec.custom(args)
  if (spec.lead?.includes(args[0])) args = args.slice(1)
  if (spec.subs && args.length > 0 && !args[0].startsWith('-')) {
    const sub = spec.subs[args[0]]
    return sub !== undefined && Object.hasOwn(spec.subs, args[0]) && fits(sub, args.slice(1))
  }
  let positional = 0
  let flags = 0
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (spec.flags?.includes(a) || spec.clusters?.test(a)) { flags++; continue }
    const valued = spec.valued ?? {}
    if (Object.hasOwn(valued, a)) {
      if (i + 1 >= args.length || !valued[a](args[++i])) return false
      continue
    }
    const long = a.match(/^(--[a-z][a-z-]*)=(.*)$/s)
    if (long && Object.hasOwn(valued, long[1])) { if (!valued[long[1]](long[2])) return false; continue }
    const short = a.match(/^(-[A-Za-z])(.+)$/s)
    if (spec.attached && short && Object.hasOwn(valued, short[1])) { if (!valued[short[1]](short[2])) return false; continue }
    if (a.startsWith('-')) return false
    if (!spec.positional?.(a)) return false
    positional++
  }
  return positional >= (spec.minPos ?? 0) && positional <= (spec.maxPos ?? 0) && flags >= (spec.minFlags ?? 0)
}

/** Whether a command may run without asking, and if not, why. */
export function classify(command) {
  if (typeof command !== 'string' || command.trim() === '') return { read: false, why: 'the command is empty' }
  const parsed = parse(command)
  if (parsed.why) return { read: false, why: parsed.why }
  const [first, ...rest] = parsed.stages
  let words = first
  const sudo = words[0] === 'sudo'
  if (sudo) {
    if (words[1] !== '-n') return { read: false, why: 'sudo without -n can prompt' }
    words = words.slice(2)
  }
  const [program, ...args] = words
  if (!Object.hasOwn(READ, program ?? '') || !fits(READ[program], args)) return { read: false, why: `\`${words.join(' ')}\` is not on the read-only list` }
  if (sudo && program === 'kubectl' && args.some((a) => /^(?:--kubeconfig=)?\/home\//.test(a))) return { read: false, why: 'kubectl would run as root with a kubeconfig that another login can write' }
  for (const [filter, ...fargs] of rest) {
    if (!Object.hasOwn(FILTERS, filter) || !fits(FILTERS[filter], fargs)) return { read: false, why: `\`${[filter, ...fargs].join(' ')}\` after a pipe is not a text filter reading the pipe` }
  }
  return { read: true }
}

/** pass (a read on a listed host), ask (anything else on one), or refuse (never runs). */
export function decide(args, config) {
  const { host, target, command } = args ?? {}
  if (!isHostName(host) || !config.hosts.includes(host)) {
    return { action: 'refuse', reason: `Refused: ${String(host)} is not one of the on-call hosts in settings.json (${config.hosts.join(', ') || 'none'}). Ask the user to run it.` }
  }
  if (target !== undefined && !isHostName(target)) return { action: 'refuse', reason: `Refused: ${String(target)} is not a host name.` }
  if (typeof command !== 'string' || command.trim() === '') return { action: 'refuse', reason: 'Refused: the command is empty.' }
  const verdict = classify(command)
  if (verdict.read) return { action: 'pass' }
  const where = target === undefined ? host : `${target} (through ${host})`
  return { action: 'ask', reason: `On ${where}: ${verdict.why}, so it may change the system.` }
}

/** The call's timeout: its own timeoutSec (whole seconds, at most ten minutes), else the configured one. */
export function timeoutFor(args, config) {
  const sec = args?.timeoutSec
  return Number.isInteger(sec) && sec > 0 ? Math.min(sec, 600) * 1000 : config.timeoutMs
}

export function run(argv, { timeoutMs, maxChars, env = process.env, signal }) {
  return new Promise((resolve) => {
    // stdin closed: a remote command that reads it ends at once instead of holding the call.
    const child = execFile('ssh', argv, { timeout: timeoutMs, killSignal: 'SIGKILL', signal, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env }, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : 255) : 0
      let output = `${stdout}${stderr ? `${stdout ? '\n' : ''}${stderr}` : ''}`
      if (error && typeof error.code !== 'number') output += `${output ? '\n' : ''}${error.killed ? `killed after ${timeoutMs} ms` : error.message}`
      if (output.length > maxChars) output = `${output.slice(0, maxChars)}\n… (${output.length - maxChars} more characters cut)`
      resolve({ exitCode, output })
    })
    child.stdin?.end()
  })
}

const TOOL = 'host_diagnostics'

export function apply(ctx, config) {
  // No hosts: the mode works from Grafana and this machine, and the tool costs no tokens.
  if (config.hosts.length === 0) return
  // ctx.logger only buffers in memory under dsh web; stderr is what the app keeps in dsh.log.
  const log = (what, args) => console.error(`[oncall-hosts] host_diagnostics ${what} host=${String(args?.host)} target=${String(args?.target ?? '-')} command=${JSON.stringify(args?.command)}`)
  ctx.tools.register(defineTool({
    name: TOOL,
    description: `Run a diagnostic command over ssh on an on-call host (${config.hosts.join(', ')}), or on a machine reached from one (target). The sandboxed shell cannot use ssh; when a skill says to run something over ssh on a host, use this tool. Read-only commands (journalctl, dmesg -T, df, free, uptime, who, w, last, id, getent passwd/group, systemctl status, kubectl get/describe/logs, crictl ps/logs, nvidia-smi -q, cat/tail of /proc, /sys, /var/log, optionally under sudo -n, piped into grep/head/tail/wc/sort/uniq) run at once. Send one read per call: ';', '&&', '||', '$(...)', printf/echo and redirects into files make a command ask, so split a combined check into separate calls. For kubectl use --kubeconfig=/abs/path and --context=NAME rather than a KUBECONFIG= prefix. Anything else waits for the user's approval; if refused, do not work around it.`,
    parameters: {
      host: { type: 'string', required: true, enum: config.hosts, description: 'The on-call host to ssh to.' },
      target: { type: 'string', description: 'A machine to reach from the host, such as a cluster node. Omit to run on the host itself.' },
      command: { type: 'string', required: true, description: 'One shell command, run by the remote shell.' },
      timeoutSec: { type: 'integer', description: `Seconds before the call is stopped, up to 600. Defaults to ${config.timeoutMs / 1000}.` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { exitCode: { type: 'integer', required: true }, output: { type: 'string', required: true } },
      },
      render: (args, value) => [{ type: 'text', text: `${args.target ? `${args.target} via ` : ''}${args.host}$ ${args.command}\n(exit ${value.exitCode})\n${value.output}` }],
    },
    async execute(args, exec) {
      const verdict = decide(args, config)
      if (verdict.action === 'refuse') {
        log('refused', args)
        throw new Error(verdict.reason)
      }
      const result = await run(sshArgv(args), { ...config, timeoutMs: timeoutFor(args, config), signal: exec.signal })
      log(`ran exit=${result.exitCode}`, args)
      return result
    },
    presentCall: (args) => ({ card: 'generic', title: `${TOOL} ${args.target ? `${args.target} via ` : ''}${args.host}: ${args.command}`, rawInput: args }),
  }))
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== TOOL) return next()
    const verdict = decide(exec.arguments, config)
    if (verdict.action !== 'ask') return next()
    log('asked', exec.arguments)
    return { kind: 'ask', reason: verdict.reason }
  })
}
