// No desktop service directories; optional activation is fixture-owned only.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../../shell/src/external-link.js', import.meta.url))
const dbus = require('dbus-native')
const name = 'org.freedesktop.portal.Desktop'
const path = '/org/freedesktop/portal/desktop'
const iface = 'org.freedesktop.portal.OpenURI'
const requestIface = 'org.freedesktop.portal.Request'

async function until(read, description, timeoutMs = 5000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await delay(10)) {
    const value = await read()
    if (value) return value
  }
  throw new Error(`timed out waiting for ${description}`)
}

export async function startPortalFixture({ mode = 'manual', allowUnrequestedReplies = false } = {}) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-portal-'))
  const config = join(dir, 'bus.conf')
  let serviceConfig = ''
  if (mode === 'activate') {
    const services = join(dir, 'services')
    mkdirSync(services)
    const worker = fileURLToPath(new URL('./portal-activation.mjs', import.meta.url))
    writeFileSync(join(services, `${name}.service`), `[D-BUS Service]\nName=${name}\nExec=${JSON.stringify(process.execPath)} ${JSON.stringify(worker)}\n`)
    serviceConfig = `<servicedir>${services.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</servicedir>`
  }
  writeFileSync(config, `<busconfig>
    <type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth>
    ${serviceConfig}
    <policy context="default"><allow own="*"/>
      <allow send_destination="*" send_requested_reply="${!allowUnrequestedReplies}"/>
      <allow receive_sender="*" receive_requested_reply="${!allowUnrequestedReplies}"/>
    </policy>
  </busconfig>`)
  const daemon = spawn('dbus-daemon', ['--nofork', '--config-file', config, '--print-address=1'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const exit = new Promise((resolve) => daemon.once('exit', resolve))
  let output = ''
  let diagnostic = ''
  let spawnError
  daemon.stdout.on('data', (chunk) => { output += chunk })
  daemon.stderr.on('data', (chunk) => { diagnostic += chunk })
  daemon.on('error', (error) => { spawnError = error })
  const requests = []
  const errors = []
  const clients = []
  let portal
  let observer
  let cursor = 0
  let closing

  const close = () => closing ??= (async () => {
    await Promise.all(clients.map((client) => client.close()))
    if (daemon.exitCode === null && daemon.signalCode === null && !spawnError) {
      daemon.kill('SIGTERM')
      await exit
    }
    if (realpathSync(dir) !== dir) throw new Error('portal fixture directory changed')
    rmSync(dir, { recursive: true, force: true })
  })()

  try {
    const address = await until(() => {
      if (spawnError) throw spawnError
      if (daemon.exitCode !== null) throw new Error(`private bus exited: ${diagnostic}`)
      return output.includes('\n') && output.split('\n')[0].trim()
    }, 'private session bus')
    const client = () => {
      const value = dbus.createClient({ busAddress: address, plainValues: true, reconnect: false })
      value.connection.on('error', (error) => errors.push(error))
      clients.push(value)
      return value
    }
    portal = client()
    observer = client()
    await observer.getId()

    const fixture = {
      env: { DBUS_SESSION_BUS_ADDRESS: address },
      requests,
      errors,
      nextRequest: async () => until(() => requests[cursor] && requests[cursor++], 'OpenURI request'),
      setMode: (value) => { mode = value },
      reply: (request, handle = request.handle, signature = 'o', source = 'portal') => {
        const sender = source === 'portal' ? portal : observer
        request.handle = handle
        sender.sendReply(request.message, signature, [handle])
      },
      replyError: (request, errorName, source = 'portal') => (source === 'portal' ? portal : observer).sendError(request.message, errorName, 'Fixture refusal'),
      respond: (request, { code = 0, path: responsePath = request.handle, source = 'portal', signature = 'ua{sv}' } = {}) => {
        const sender = source === 'portal' ? portal : observer
        sender.connection.message({
          type: dbus.messageType.signal, serial: sender.nextSerial(),
          destination: request.sender, path: responsePath,
          interface: requestIface, member: 'Response', signature,
          body: signature === 'ua{sv}' ? [code, {}] : ['malformed'],
        })
      },
      isConnected: (sender) => observer.invokeDbus({ member: 'NameHasOwner', signature: 's', body: [sender] }),
      peerPid: (sender) => observer.invokeDbus({ member: 'GetConnectionUnixProcessID', signature: 's', body: [sender] }),
      waitForDisconnect: (sender) => until(async () => !(await fixture.isConnected(sender)), 'portal client disconnect'),
      dropPortal: () => portal.close(),
      dropBus: async () => { daemon.kill('SIGTERM'); await exit },
      close,
    }
    portal.setMethodCallHandler(path, iface, 'OpenURI', [(parentWindow, uri, options, message) => {
      const token = dbus.toPlain(options).handle_token ?? 'fixture'
      const request = {
        parentWindow, uri, options: dbus.toPlain(options), sender: message.sender,
        signature: message.signature, message,
        handle: `${path}/request/${message.sender.slice(1).replaceAll('.', '_')}/${token}`,
      }
      requests.push(request)
      if (mode === 'denied' || mode === 'unknown-method') {
        portal.sendError(message, mode === 'denied' ? 'org.freedesktop.portal.Error.NotAllowed' : 'org.freedesktop.DBus.Error.UnknownMethod', 'Fixture refusal')
      } else if (mode === 'disconnect') {
        void portal.close()
      } else if (mode !== 'manual' && mode !== 'no-reply') {
        fixture.reply(request)
        if (mode !== 'no-response') fixture.respond(request, { code: mode === 'cancel' ? 1 : mode === 'failed' ? 2 : 0 })
      }
      // Raw replies allow deliberately early signals and malformed return signatures.
      return new Promise(() => {})
    }, 'o'])
    if (mode !== 'unavailable' && mode !== 'activate') await portal.requestName(name, 0)
    return fixture
  } catch (error) {
    await close()
    throw error
  }
}
