// dsh imports the retired $DSH_HOME/settings.yaml into the active profile once
// and renames it to settings.yaml.imported. An OpenRouter `models` list carried
// over by that import is an explicit pin: it replaces the shipped catalog, so
// models added since then (including the app's 1214 catalog patch) disappear
// from the picker. Drop only the OpenRouter pin while the list is still the
// imported one; lists later edited in the profile layer are the user's.
import { closeSync, existsSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { PROFILE } from './profile.js'

const LEGACY_SETTINGS = 'settings.yaml'
const IMPORTED_SETTINGS = 'settings.yaml.imported'

function openrouterFrom(YAML, entry) {
  if (!YAML.isMap(entry)) return undefined
  const providers = entry.get('providers')
  if (!YAML.isMap(providers)) return undefined
  const openrouter = providers.get('openrouter')
  return YAML.isMap(openrouter) ? openrouter : undefined
}

function openrouterRoute(YAML, row) {
  return YAML.isMap(row) ? openrouterFrom(YAML, row.get('config')) : undefined
}

function openrouterModels(YAML, doc) {
  if (!YAML.isSeq(doc.contents)) return undefined
  for (const row of doc.contents.items) {
    if (!YAML.isMap(row) || row.get('id') !== 'llm-pi-ai') continue
    const route = openrouterRoute(YAML, row)
    const models = route?.get('models')
    if (models !== undefined) return { route, models: models.toJSON() }
  }
  return undefined
}

function legacyOpenrouterRoute(YAML, doc) {
  if (!YAML.isMap(doc.contents)) return undefined
  return openrouterFrom(YAML, doc.contents.get('llm-pi-ai'))
}

function legacyModels(YAML, text) {
  const doc = YAML.parseDocument(text)
  if (doc.errors.length) return undefined
  const models = legacyOpenrouterRoute(YAML, doc)?.get('models')?.toJSON()
  return Array.isArray(models) && models.length > 0 ? models : undefined
}

function backupOnce(path, text, mode) {
  // The first copy before migration is the recovery point; later runs never replace it.
  try {
    writeFileSync(`${path}.bak`, text, { mode, flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

function writeAtomic(path, text, mode) {
  const tmp = `${path}.${process.pid}.tmp`
  let fd
  try {
    try { unlinkSync(tmp) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    fd = openSync(tmp, 'w', mode)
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

/**
 * Remove an OpenRouter model pin that arrived through dsh's legacy settings
 * import. A regular settings.yaml is trimmed before its import; an already
 * imported profile is trimmed when its list still equals settings.yaml.imported.
 * The original file is kept beside it as .bak on the first rewrite.
 * @returns whether a pin was removed.
 */
export function migrateImportedModelList({ dshHome, runtimeDir }) {
  const YAML = createRequire(join(runtimeDir, 'package.json'))('yaml')
  let changed = false

  const patchPath = join(dshHome, 'profiles', PROFILE, 'cordis.patch.yml')
  let patchStat
  try { patchStat = lstatSync(patchPath) } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (patchStat?.isFile()) {
    const importedPath = join(dshHome, IMPORTED_SETTINGS)
    let imported
    try { imported = legacyModels(YAML, readFileSync(importedPath, 'utf8')) } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (imported) {
      const patchText = readFileSync(patchPath, 'utf8')
      const doc = YAML.parseDocument(patchText)
      const found = doc.errors.length ? undefined : openrouterModels(YAML, doc)
      if (found && isDeepStrictEqual(found.models, imported)) {
        backupOnce(patchPath, patchText, patchStat.mode & 0o777)
        found.route.delete('models')
        writeAtomic(patchPath, String(doc), patchStat.mode & 0o777)
        changed = true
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
    // .imported marker exists and a freshly restored settings.yaml is the user's.
    if (!existsSync(join(dshHome, IMPORTED_SETTINGS))) {
      const settingsText = readFileSync(settingsPath, 'utf8')
      const doc = YAML.parseDocument(settingsText)
      const route = doc.errors.length === 0 ? legacyOpenrouterRoute(YAML, doc) : undefined
      if (doc.errors.length === 0 && YAML.isMap(route) && route.has('models')) {
        backupOnce(settingsPath, settingsText, settingsStat.mode & 0o777)
        route.delete('models')
        writeAtomic(settingsPath, String(doc), settingsStat.mode & 0o777)
        changed = true
      }
    }
  }

  return changed
}
