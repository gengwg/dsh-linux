// Offer the curated DSH Linux index as a Discover source once per profile.
// The production URL is fixed; DSH_LINUX_PLUGIN_INDEX_URL is a development and
// test override so local runs never need the public host to be reachable.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'dsh-linux-plugin-market-default'

export const DEFAULT_PLUGIN_INDEX_URL = 'https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json'

/** The index the default offer adds, honoring the development override. */
export function pluginIndexUrl(env = process.env) {
  return env.DSH_LINUX_PLUGIN_INDEX_URL || DEFAULT_PLUGIN_INDEX_URL
}

/** The profile-local record of a completed offer. */
export function statePath(profileDir) {
  return join(profileDir, '.plugin-market-default.json')
}

/**
 * Offer the default index once. The record marks a completed offer; its
 * absence means never offered, and a malformed or unreadable record fails
 * closed so a hand-edited file is never reinterpreted as "offered".
 *
 * Returns one of:
 * - 'offered': the stable URL was appended and the offer recorded.
 * - 'already-configured': the stable URL was already a source; recorded only.
 * - 'already-offered': a valid record existed; no list, no write, no re-add.
 * - 'failed': the record was malformed/unreadable or the settings write failed.
 */
export async function offerDefaultPluginIndex({ market, profileDir, env = process.env, logger = console }) {
  const path = statePath(profileDir)
  if (existsSync(path)) {
    let record
    try { record = JSON.parse(readFileSync(path, 'utf8')) } catch { record = undefined }
    if (record && typeof record === 'object' && !Array.isArray(record) && record.offered === true) {
      return 'already-offered'
    }
    logger.warn?.('plugin-market-default: state record is malformed or unreadable; leaving the default source unoffered')
    return 'failed'
  }

  const url = pluginIndexUrl(env)
  let sources
  try {
    sources = (await market.listIndexes()).map((source) => source.url)
  } catch (error) {
    logger.warn?.(`plugin-market-default: could not list index sources: ${error.message}`)
    return 'failed'
  }

  if (sources.includes(url)) {
    writeRecord(path, url)
    return 'already-configured'
  }

  try {
    await market.setIndexes([...sources, url])
  } catch (error) {
    logger.warn?.(`plugin-market-default: could not add the default index source: ${error.message}`)
    return 'failed'
  }
  writeRecord(path, url)
  return 'offered'
}

function writeRecord(path, url) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ offered: true, url }, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

/**
 * Cordis entry point: run the offer only once the market service is mounted.
 * Not a module-level inject: dsh warns at every start about a row that waits
 * for a service, and Discover can be switched off.
 */
export function apply(ctx) {
  ctx.inject(['pluginMarket', 'profileContext'], (scope) => {
    offerDefaultPluginIndex({
      market: scope.pluginMarket,
      profileDir: scope.profileContext.dir,
      env: process.env,
      logger: scope.logger,
    }).catch((error) => {
      scope.logger?.warn?.(`plugin-market-default: offer failed: ${error.message}`)
    })
  })
}
