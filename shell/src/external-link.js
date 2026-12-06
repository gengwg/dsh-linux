// Links leaving the app open in the system browser only for web addresses;
// other schemes (file:, custom app handlers) could start local programs.
export function opensInBrowser(url) {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) } catch { return false }
}
