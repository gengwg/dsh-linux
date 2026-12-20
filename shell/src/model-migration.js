// dsh imports the retired $DSH_HOME/settings.yaml into the active profile once
// and renames it to settings.yaml.imported. An OpenRouter `models` list carried
// over by that import is an explicit pin: it replaces the shipped catalog, so
// models added since then (including the app's 1214 catalog patch) disappear
// from the picker. Drop only the OpenRouter pin while the list is still the
// imported one; lists later edited in the profile layer are the user's.
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { PROFILE } from './profile.js'

const LEGACY_SETTINGS = 'settings.yaml'
const IMPORTED_SETTINGS = 'settings.yaml.imported'

function openrouterRoute(YAML, row) {
  if (!YAML.isMap(row)) return undefined
  const config = row.get('config')
  if (!YAML.isMap(config)) return undefined
  const providers = config.get('providers')
  if (!YAML.isMap(providers)) return undefined
  const openrouter = providers.get('openrouter')
  return YAML.isMap(openrouter) ? openrouter : undefined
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

function legacyModels(YAML, text) {
  const doc = YAML.parseDocument(text)
  if (doc.errors.length) return undefined
  const data = doc.toJS()
  const models = data?.['llm-pi-ai']?.providers?.openrouter?.models
  return Array.isArray(models) && models.length > 0 ? models : undefined
}

function writeAtomic(path, text, mode) {
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, text, { mode })
    renameSync(tmp, path)
  } catch (error) {
    try { unlinkSync(tmp) } catch (cleanup) { if (cleanup.code !== 'ENOENT') throw cleanup }
    throw error
  }
}

/**
 * Remove an OpenRouter model pin that arrived through dsh's legacy settings
 * import. A regular settings.yaml is trimmed before its import; an already
 * imported profile is trimmed when its list still equals settings.yaml.imported.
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
      const doc = YAML.parseDocument(readFileSync(patchPath, 'utf8'))
      const found = doc.errors.length ? undefined : openrouterModels(YAML, doc)
      if (found && isDeepStrictEqual(found.models, imported)) {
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
    const doc = YAML.parseDocument(readFileSync(settingsPath, 'utf8'))
    const entry = YAML.isMap(doc.contents) ? doc.contents.get('llm-pi-ai') : undefined
    const route = YAML.isMap(entry) ? entry.get('providers')?.get?.('openrouter') : undefined
    if (doc.errors.length === 0 && YAML.isMap(route) && route.has('models')) {
      route.delete('models')
      writeAtomic(settingsPath, String(doc), settingsStat.mode & 0o777)
      changed = true
    }
  }

  return changed
}
