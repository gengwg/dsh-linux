// dsh 0.4.0 deleted the workflow and Ralph tools. A mode saved from the Web
// editor, or rewritten by a plugin, is a full copy of its plugin list, and one
// row naming a deleted package makes the whole mode unusable. Drop those rows
// once per profile.
//
// The first 0.4.0 start also rewrites the workspace and schedule stores into a
// form earlier releases refuse, so keep a copy of both for a downgrade.
import { copyFileSync, constants, existsSync, lstatSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { backupOnce, markMigrated, writeAtomic } from './model-migration.js'
import { PROFILE } from './profile.js'

const MARKER = '.dsh-0.4.0-migrated'
const BACKUP_SUFFIX = '.pre-0.4.0.bak'
const STORES = ['workspace.json', 'schedule.json']
const RETIRED = new Set([
  '@deepseek-ai/dsh-workflow-ptc',
  '@deepseek-ai/dsh-tool-workflow',
  '@deepseek-ai/dsh-tool-ralph',
  '@deepseek-ai/dsh-client-ui-workflow-run',
])

/** Remove retired rows below `node` and the isolation key only they used; returns whether anything changed. */
function dropRetired(YAML, node) {
  if (YAML.isPair(node)) return dropRetired(YAML, node.value)
  if (!YAML.isCollection(node)) return false
  let changed = false
  if (YAML.isSeq(node)) {
    const kept = node.items.filter((item) => !YAML.isMap(item) || !RETIRED.has(item.get('name')))
    changed = kept.length !== node.items.length
    node.items = kept
  } else {
    const isolate = node.get('isolate')
    if (YAML.isMap(isolate) && isolate.delete('workflowEngine')) {
      if (isolate.items.length === 0) node.delete('isolate')
      changed = true
    }
  }
  for (const item of node.items) if (dropRetired(YAML, item)) changed = true
  return changed
}

/** Copy each store once; returns the failures, so one cannot stop the rest of the migration. */
function keepStores(dshHome) {
  const failures = []
  for (const name of STORES) {
    const path = join(dshHome, 'storages', name)
    if (!existsSync(path)) continue
    try { copyFileSync(path, `${path}${BACKUP_SUFFIX}`, constants.COPYFILE_EXCL) } catch (error) {
      if (error?.code !== 'EEXIST') failures.push(error)
    }
  }
  return failures
}

/**
 * Prepare a home last used with dsh 0.3 for 0.4. Runs before the Host starts.
 * @returns whether the profile's patch layer changed.
 * @throws after migrating, when a store could not be copied.
 */
export function migrateToDsh040({ dshHome, runtimeDir }) {
  const profileDir = join(dshHome, 'profiles', PROFILE)
  const markerPath = join(profileDir, MARKER)
  if (existsSync(markerPath)) return false
  const failures = keepStores(dshHome)
  let changed = false
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const stat = lstatSync(patchPath, { throwIfNoEntry: false })
  // A symlinked patch layer belongs to a dotfiles checkout; leave its target alone.
  if (stat?.isFile()) {
    const YAML = createRequire(join(runtimeDir, 'package.json'))('yaml')
    const text = readFileSync(patchPath, 'utf8')
    const doc = YAML.parseDocument(text)
    if (doc.errors.length === 0 && dropRetired(YAML, doc.contents)) {
      backupOnce(patchPath, text, BACKUP_SUFFIX)
      writeAtomic(patchPath, String(doc), stat.mode & 0o777)
      changed = true
    }
  }
  // Marked even after a failed copy: by the next launch 0.4 has rewritten the
  // store, and a copy taken then would pass for the 0.3 one.
  if (existsSync(profileDir)) markMigrated(markerPath, 'dsh 0.4.0 migration handled\n')
  if (failures.length > 0) throw new Error(`no downgrade copy was kept: ${failures.map((error) => error.message).join('; ')}`)
  return changed
}
