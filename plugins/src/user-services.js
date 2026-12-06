// Read-only view of the user's own systemd services and timers for Debug mode.
// The sandboxed shell cannot reach the user bus, and opening it to the sandbox
// would also expose the keyring and let commands start units. This tool runs a
// fixed set of read commands from the dsh host instead: no shell, unit names
// validated, nothing that starts, stops or edits a unit.
import { execFile } from 'node:child_process'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-linux-user-services'
export const inject = ['tools']

export const Config = z.object({
  timeoutMs: z.natural().default(15000).description('Per command.'),
  maxChars: z.natural().default(20000).description('Output kept per call; the rest is cut.'),
})

export const ACTIONS = ['list', 'timers', 'failed', 'status', 'journal']
// systemd unit names: letters, digits and :-_.\@ (systemd.unit(5)); never an option.
const UNIT = /^[A-Za-z0-9:_.\\@-]{1,255}$/

/** The command line for one request; throws on anything outside the read set. */
export function commandFor({ action, unit, lines = 50 }) {
  if (!ACTIONS.includes(action)) throw new Error(`action must be one of ${ACTIONS.join(', ')}`)
  const n = Math.min(Math.max(Number.isInteger(lines) ? lines : 50, 1), 500)
  if (action === 'status' || action === 'journal') {
    if (typeof unit !== 'string' || !UNIT.test(unit) || unit.startsWith('-')) throw new Error('unit must be a systemd unit name, such as backup.service or backup.timer')
  }
  switch (action) {
    case 'list': return ['systemctl', ['--user', 'list-units', '--all', '--no-pager', '--plain']]
    case 'timers': return ['systemctl', ['--user', 'list-timers', '--all', '--no-pager']]
    case 'failed': return ['systemctl', ['--user', 'list-units', '--failed', '--no-pager', '--plain']]
    case 'status': return ['systemctl', ['--user', 'status', `--lines=${n}`, '--no-pager', '--', unit]]
    case 'journal': return ['journalctl', ['--user', `--unit=${unit}`, `--lines=${n}`, '--no-pager', '--output=short-iso']]
  }
}

export function run(command, args, { timeoutMs, maxChars, env = process.env, signal }) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, signal, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...env, SYSTEMD_PAGER: '', SYSTEMD_COLORS: '0' } }, (error, stdout, stderr) => {
      // `systemctl status` exits 3 for an inactive unit: still an answer, not a failure.
      const exitCode = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      let output = `${stdout}${stderr ? `${stdout ? '\n' : ''}${stderr}` : ''}`
      if (error && typeof error.code !== 'number') output += `${output ? '\n' : ''}${error.message}`
      if (output.length > maxChars) output = `${output.slice(0, maxChars)}\n… (${output.length - maxChars} more characters cut)`
      resolve({ command: [command, ...args].join(' '), exitCode, output })
    })
  })
}

export function apply(ctx, config) {
  ctx.tools.register(defineTool({
    name: 'user_services',
    description: "Read the state of the user's own systemd services and timers (`systemctl --user`, `journalctl --user`), which the sandboxed shell cannot reach. Read-only. Actions: list (all user units), timers (next and last runs), failed, status (one unit, with its latest log lines), journal (recent log lines of one unit). System services work from the shell: `systemctl status <unit>`, `journalctl -u <unit>`.",
    parameters: {
      action: { type: 'string', required: true, enum: ACTIONS, description: 'What to read.' },
      unit: { type: 'string', description: 'Unit name for status and journal, such as backup.service or backup.timer.' },
      lines: { type: 'integer', description: 'Log lines for status and journal, 1 through 500. Defaults to 50.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          command: { type: 'string', required: true },
          exitCode: { type: 'integer', required: true },
          output: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `$ ${value.command}\n(exit ${value.exitCode})\n${value.output}` }],
    },
    async execute(args, exec) {
      const [command, argv] = commandFor(args)
      return run(command, argv, { ...config, signal: exec.signal })
    },
    presentCall: (args) => ({ card: 'generic', title: `user_services ${args.action}${args.unit ? ` ${args.unit}` : ''}`, rawInput: args }),
  }))
}
