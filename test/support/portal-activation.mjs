// Activated only by a fixture-owned service file on its private bus.
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../shell/src/external-link.js', import.meta.url))
const dbus = require('dbus-native')
const busAddress = process.env.DBUS_STARTER_ADDRESS
if (!busAddress) throw new Error('portal activation fixture requires a starter bus')
const bus = dbus.createClient({ busAddress, plainValues: true, reconnect: false })
bus.connection.on('error', () => process.exit(1))
bus.connection.on('close', () => process.exit(0))
const path = '/org/freedesktop/portal/desktop'
bus.setMethodCallHandler(path, 'org.freedesktop.portal.OpenURI', 'OpenURI', [(_parent, _uri, options, message) => {
  const handle = `${path}/request/${message.sender.slice(1).replaceAll('.', '_')}/${options.handle_token}`
  setImmediate(() => bus.connection.message({
    type: dbus.messageType.signal, serial: bus.nextSerial(),
    destination: message.sender, path: handle, interface: 'org.freedesktop.portal.Request',
    member: 'Response', signature: 'ua{sv}', body: [0, {}],
  }))
  return handle
}, 'o'])
await bus.requestName('org.freedesktop.portal.Desktop', 0)
