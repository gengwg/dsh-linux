// dsh imports the retired $DSH_HOME/settings.yaml into the active profile once
// and renames it to settings.yaml.imported. An OpenRouter `models` list carried
// over by that import is an explicit pin: it replaces the shipped catalog, so
// models added since then (including the app's 1214 catalog patch) disappear
// from the picker. Drop that pin once per profile; a marker records the pass,
// so a matching list the user writes later is left alone.
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { PROFILE } from './profile.js'

const LEGACY_SETTINGS = 'settings.yaml'
const IMPORTED_SETTINGS = 'settings.yaml.imported'
const MARKER = '.legacy-openrouter-models-migrated'
const ROW_ID = 'llm-pi-ai'
const ROUTE_KEY = 'openrouter'

function openrouterFrom(YAML, entry) {
  if (!YAML.isMap(entry)) return undefined
  const providers = entry.get('providers')
  if (!YAML.isMap(providers)) return undefined
  const openrouter = providers.get(ROUTE_KEY)
  return YAML.isMap(openrouter) ? openrouter : undefined
}

function openrouterRoute(YAML, row) {
  return YAML.isMap(row) ? openrouterFrom(YAML, row.get('config')) : undefined
}

function openrouterModels(YAML, doc) {
  if (!YAML.isSeq(doc.contents)) return undefined
  for (const row of doc.contents.items) {
    if (!YAML.isMap(row) || row.get('id') !== ROW_ID) continue
    const route = openrouterRoute(YAML, row)
    const models = route?.get('models')
    if (models !== undefined) return { route, models: models.toJSON() }
  }
  return undefined
}

function legacyOpenrouterRoute(YAML, doc) {
  if (!YAML.isMap(doc.contents)) return undefined
  return openrouterFrom(YAML, doc.contents.get(ROW_ID))
}

// undefined: missing or unparsable; { models }: parsed, with or without a pin.
function readLegacyModels(YAML, path) {
  let text
  try { text = readFileSync(path, 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  const doc = YAML.parseDocument(text)
  if (doc.errors.length) return undefined
  const models = legacyOpenrouterRoute(YAML, doc)?.get('models')?.toJSON()
  return { models: Array.isArray(models) && models.length > 0 ? models : undefined }
}

export function backupOnce(path, text, suffix = '.bak') {
  // The first copy before migration is the recovery point; later runs never replace it.
  try {
    writeFileSync(`${path}${suffix}`, text, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

export function writeAtomic(path, text, mode) {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(tmp, 'wx', mode)
    fchmodSync(fd, mode)
    writeSync(fd, text)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmp, path)
    const dir = openSync(dirname(path), 'r')
    try { fsyncSync(dir) } finally { closeSync(dir) }
  } catch (error) {
    if (fd !== undefined) try { closeSync(fd) } catch {}
    try { unlinkSync(tmp) } catch (cleanup) { if (cleanup.code !== 'ENOENT') throw cleanup }
    throw error
  }
}

export function markMigrated(markerPath, note = 'legacy openrouter models migration handled\n') {
  try {
    writeFileSync(markerPath, note, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

/**
 * Remove an OpenRouter model pin that arrived through dsh's legacy settings
 * import. A regular settings.yaml is trimmed before its one-time import; an
 * already imported profile is trimmed once when its list still equals
 * settings.yaml.imported. The original file is kept beside it as .bak.
 * @returns whether a pin was removed.
 */
export function migrateImportedModelList({ dshHome, runtimeDir }) {
  const YAML = createRequire(join(runtimeDir, 'package.json'))('yaml')
  const importedPath = join(dshHome, IMPORTED_SETTINGS)
  const markerPath = join(dshHome, 'profiles', PROFILE, MARKER)
  let changed = false

  // The profile layer only exists after dsh's one-time import, and only once:
  // the marker keeps a later user-authored list identical to the old import.
  if (existsSync(importedPath) && !existsSync(markerPath)) {
    const legacy = readLegacyModels(YAML, importedPath)
    if (legacy) {
      if (!legacy.models) markMigrated(markerPath)
      else {
        const patchPath = join(dshHome, 'profiles', PROFILE, 'cordis.patch.yml')
        let patchStat
        try { patchStat = lstatSync(patchPath) } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        if (!patchStat) markMigrated(markerPath)
        else if (patchStat.isFile()) {
          const patchText = readFileSync(patchPath, 'utf8')
          const doc = YAML.parseDocument(patchText)
          if (doc.errors.length === 0) {
            const found = openrouterModels(YAML, doc)
            if (found && isDeepStrictEqual(found.models, legacy.models)) {
              backupOnce(patchPath, patchText)
              found.route.delete('models')
              writeAtomic(patchPath, String(doc), patchStat.mode & 0o777)
              changed = true
            }
          }
          // Rewrite first, then mark: a crash between them only replays a no-op
          // comparison next launch. A malformed patch is not ours to fix or re-parse.
          markMigrated(markerPath)
        }
      }
    }
  }

  // A symlinked legacy file belongs to a dotfiles checkout; leave its target alone.
  const settingsPath = join(dshHome, LEGACY_SETTINGS)
  let settingsStat
  try { settingsStat = lstatSync(settingsPath) } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (settingsStat?.isFile()) {
    // Only trim the file dsh is about to import; after the one-time import its
    // .imported copy exists and a freshly restored settings.yaml is the user's.
    if (!existsSync(importedPath)) {
      const settingsText = readFileSync(settingsPath, 'utf8')
      const doc = YAML.parseDocument(settingsText)
      const route = doc.errors.length === 0 ? legacyOpenrouterRoute(YAML, doc) : undefined
      if (doc.errors.length === 0 && YAML.isMap(route) && route.has('models')) {
        backupOnce(settingsPath, settingsText)
        route.delete('models')
        writeAtomic(settingsPath, String(doc), settingsStat.mode & 0o777)
        changed = true
      }
    }
  }

  return changed
}
