import { PORTAL_REQUEST_TIMEOUT_MS, requestPortalOpen } from './desktop-portal.js'

// Links leaving the app open in the system browser only for web addresses;
// other schemes (file:, custom app handlers) could start local programs.
export function opensInBrowser(url) {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) } catch { return false }
}

/** The setup page may open only the key pages it links to. */
export function isSetupLink(url) {
  return /^https:\/\/(platform\.deepseek\.com|platform\.openai\.com|openrouter\.ai)\//.test(url)
}

export const PORTAL_TIMEOUT_MS = PORTAL_REQUEST_TIMEOUT_MS
export const PORTAL_TIMEOUT_MESSAGE = 'web link open was not confirmed: desktop portal timed out'

// Chromium sets no-new-privs, which prevents snap-confine from launching a Snap
// browser. The desktop portal runs outside this process tree and can open it.
export async function openInBrowser(url, { env = process.env, onError = () => {}, openExternal } = {}) {
  if (!opensInBrowser(url)) throw new Error('unsupported URL scheme')
  const outcome = await requestPortalOpen(url, { env })
  if (outcome.status === 'opened') return
  if (outcome.status === 'unavailable') {
    try { await openExternal(url); return } catch (error) {
      onError(`portal unavailable (${outcome.reason}); direct open failed`)
      throw error
    }
  }
  let message
  if (outcome.status === 'cancelled') message = 'Desktop portal request cancelled'
  else if (outcome.status === 'unconfirmed') message = outcome.reason === 'timeout' ? 'Desktop portal timed out' : 'Desktop portal response was not confirmed'
  else if (outcome.reason === 'denied') message = 'Desktop portal refused the link'
  else if (outcome.reason === 'protocol') message = 'Desktop portal returned an invalid response'
  else message = 'Desktop portal did not open the link'
  onError(message === 'Desktop portal timed out' ? PORTAL_TIMEOUT_MESSAGE : message)
  throw new Error(message)
}
