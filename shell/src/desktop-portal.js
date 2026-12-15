import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import dbus from 'dbus-native'

const BUS = 'org.freedesktop.DBus'
const PORTAL = 'org.freedesktop.portal.Desktop'
const PATH = '/org/freedesktop/portal/desktop'
const REQUEST = 'org.freedesktop.portal.Request'
const missingService = new Set(['org.freedesktop.DBus.Error.ServiceUnknown', 'org.freedesktop.DBus.Error.NameHasNoOwner'])
const missingMethod = new Set(['org.freedesktop.DBus.Error.UnknownMethod', 'org.freedesktop.DBus.Error.UnknownInterface'])
const denied = new Set(['org.freedesktop.DBus.Error.AccessDenied', 'org.freedesktop.DBus.Error.AuthFailed', 'org.freedesktop.portal.Error.NotAllowed'])

export const PORTAL_REQUEST_TIMEOUT_MS = 5000
export const PORTAL_RESPONSE_TIMEOUT_MS = 120000

class ProtocolError extends Error {}

function responseOutcome(message) {
  const body = message.body
  if (message.signature !== 'ua{sv}' || !Array.isArray(body) || body.length !== 2 || !body[1] || typeof body[1] !== 'object' || Array.isArray(body[1])) {
    return { status: 'failed', reason: 'protocol' }
  }
  if (body[0] === 0) return { status: 'opened' }
  if (body[0] === 1) return { status: 'cancelled' }
  if (body[0] === 2) return { status: 'failed', reason: 'portal' }
  return { status: 'failed', reason: 'protocol' }
}

export function requestPortalOpen(url, { env = process.env, requestTimeoutMs = PORTAL_REQUEST_TIMEOUT_MS, responseTimeoutMs = PORTAL_RESPONSE_TIMEOUT_MS } = {}) {
  const address = env.DBUS_SESSION_BUS_ADDRESS
    ? { busAddress: env.DBUS_SESSION_BUS_ADDRESS }
    : env.XDG_RUNTIME_DIR ? { socket: join(env.XDG_RUNTIME_DIR, 'bus') } : undefined
  // An explicit environment must never fall through to the process's desktop bus.
  if (!address) return Promise.resolve({ status: 'unavailable', reason: 'bus' })

  return new Promise((resolve) => {
    let bus
    try { bus = dbus.createClient({ ...address, authMethods: ['EXTERNAL'], plainValues: true, reconnect: false, timeout: 0 }) } catch {
      resolve({ status: 'unavailable', reason: 'bus' })
      return
    }
    const connection = bus.connection
    const early = new Map()
    let owner
    let handle
    let sent = false
    let settled = false
    let timer

    function finish(outcome) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      early.clear()
      connection.removeListener('message', onMessage)
      const closed = () => {
        connection.removeListener('error', onDisconnect)
        connection.removeListener('close', onDisconnect)
        connection.removeListener('handlerError', onProtocolError)
        resolve(outcome)
      }
      if (connection.stream.closed) closed()
      else {
        connection.once('close', closed)
        // Do not wait for an unresponsive peer to acknowledge a graceful close.
        connection.stream.destroy()
      }
    }

    function deadline(ms) {
      clearTimeout(timer)
      timer = setTimeout(() => finish(sent
        ? { status: 'unconfirmed', reason: 'timeout' }
        : { status: 'unavailable', reason: 'bus' }), ms)
    }

    function onDisconnect() {
      finish(sent ? { status: 'unconfirmed', reason: 'disconnect' } : { status: 'unavailable', reason: 'bus' })
    }

    function onProtocolError() {
      finish({ status: 'failed', reason: 'protocol' })
    }

    function onMessage(message) {
      if (message.type !== dbus.messageType.signal) return
      if (message.sender === BUS && message.interface === BUS && message.member === 'NameOwnerChanged' && message.body?.[0] === owner && message.body?.[2] === '') {
        finish(sent ? { status: 'unconfirmed', reason: 'disconnect' } : { status: 'unavailable', reason: 'service' })
        return
      }
      if (!sent || message.sender !== owner || message.interface !== REQUEST || message.member !== 'Response') return
      if (typeof message.path !== 'string' || !message.path.startsWith(`${PATH}/request/`)) return
      if (handle) {
        if (message.path === handle) finish(responseOutcome(message))
        return
      }
      // One request owns this connection. Bound unexpected pre-reply traffic,
      // and retain only outcomes, not arbitrary portal result dictionaries.
      if (early.has(message.path)) return
      if (early.size >= 16) { onProtocolError(); return }
      early.set(message.path, responseOutcome(message))
    }

    function invoke(destination, path, iface, member, signature, body) {
      return new Promise((accept, reject) => {
        bus.invoke({ destination, path, interface: iface, member, signature, body }, function (error, ...args) {
          const reply = error?.reply ?? this?.message
          if (reply && reply.sender !== destination && !(error && reply.sender === BUS)) {
            reject(new ProtocolError('Unexpected D-Bus reply sender'))
          } else if (error) reject(error)
          else accept({ args, signature: reply?.signature })
        })
      })
    }
    const invokeBus = (member, signature, body) => invoke(BUS, '/org/freedesktop/DBus', BUS, member, signature, body)

    connection.on('error', onDisconnect)
    connection.on('close', onDisconnect)
    connection.on('handlerError', onProtocolError)
    connection.on('message', onMessage)
    deadline(requestTimeoutMs)

    async function start() {
      let identity
      try { identity = await invokeBus('GetNameOwner', 's', [PORTAL]) } catch (error) {
        if (!missingService.has(error.dbusName)) throw error
        if (settled) return
        const activation = await invokeBus('StartServiceByName', 'su', [PORTAL, 0])
        if (settled) return
        if (activation.signature !== 'u' || activation.args.length !== 1 || ![1, 2].includes(activation.args[0])) throw new ProtocolError('Invalid activation reply')
        identity = await invokeBus('GetNameOwner', 's', [PORTAL])
      }
      if (settled) return
      owner = identity.args[0]
      if (identity.signature !== 's' || identity.args.length !== 1 || typeof owner !== 'string' || !owner.startsWith(':') || !dbus.isValidBusName(owner)) throw new ProtocolError('Invalid portal owner')
      await invokeBus('AddMatch', 's', [`type='signal',sender='${BUS}',interface='${BUS}',member='NameOwnerChanged',arg0='${owner}'`])
      if (settled) return
      sent = true
      // Responses are unicast to our unique name; reception is already attached.
      // Address the captured owner so a replacement cannot take over this request.
      const reply = await invoke(owner, PATH, 'org.freedesktop.portal.OpenURI', 'OpenURI', 'ssa{sv}', [
        '', url, { handle_token: new dbus.Variant('s', `dsh_${randomUUID().replaceAll('-', '')}`) },
      ])
      if (settled) return
      handle = reply.args[0]
      if (reply.signature !== 'o' || reply.args.length !== 1 || typeof handle !== 'string' || !dbus.isValidObjectPath(handle) || !handle.startsWith(`${PATH}/request/`)) throw new ProtocolError('Invalid portal handle')
      deadline(responseTimeoutMs)
      const received = early.get(handle)
      early.clear()
      if (received) finish(received)
    }

    start().catch((error) => {
      // A callee can report a nested service failure after receiving the URI.
      const serviceUnavailable = missingService.has(error.dbusName) && (!sent || error.reply?.sender === BUS)
      if (error instanceof ProtocolError) finish({ status: 'failed', reason: 'protocol' })
      else if (denied.has(error.dbusName)) finish({ status: 'failed', reason: 'denied' })
      else if (serviceUnavailable || (!sent && error.dbusName?.startsWith('org.freedesktop.DBus.Error.Spawn.'))) finish({ status: 'unavailable', reason: 'service' })
      else if (missingMethod.has(error.dbusName)) finish({ status: 'unavailable', reason: 'method' })
      else if (['org.freedesktop.DBus.Error.NoReply', 'org.freedesktop.DBus.Error.Disconnected'].includes(error.dbusName)) onDisconnect()
      else finish({ status: 'failed', reason: 'portal' })
    })
  })
}
