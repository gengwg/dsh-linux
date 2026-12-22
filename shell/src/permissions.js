// Session permissions for the app window: the lock-down allowlist, plus
// microphone capture for the app's own page (voice input). Camera and other
// origins stay denied.

const allowed = new Set(['clipboard-sanitized-write', 'notifications', 'fullscreen'])

function isAppOrigin(requestingOrigin, appOrigin) {
  if (!appOrigin) return false
  try { return new URL(requestingOrigin).origin === appOrigin } catch { return false }
}

// A request carries mediaTypes; Chromium's follow-up check carries mediaType.
function requestsAudioOnly(details) {
  if (Array.isArray(details?.mediaTypes)) return details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === 'audio')
  return details?.mediaType === 'audio'
}

export function permitsPermission(permission, details, requestingOrigin, appOrigin) {
  if (allowed.has(permission)) return true
  return permission === 'media' && requestsAudioOnly(details) && isAppOrigin(requestingOrigin, appOrigin)
}

export function lockDownSession(ses, appOriginOf) {
  ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(permitsPermission(permission, details, details?.securityOrigin ?? details?.requestingUrl, appOriginOf())))
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
    permitsPermission(permission, details, requestingOrigin ?? details?.securityOrigin, appOriginOf()))
}
