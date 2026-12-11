import { readSettings, writeSettings } from '../settings.js'

const key = (entry) => `${entry.source}\0${entry.id}`
const valid = (entry) => entry && typeof entry.source === 'string' && typeof entry.id === 'string'

export function readImportStore(env = process.env) {
  const settings = readSettings(env)
  return {
    queue: (settings.sessionImportQueue ?? []).filter(valid),
    imports: (settings.sessionImports ?? []).filter(valid),
    status: settings.sessionImportStatus && typeof settings.sessionImportStatus === 'object' ? settings.sessionImportStatus : undefined,
  }
}

export function mergeImportQueue(current, selections) {
  const entries = [...current]
  const seen = new Set(entries.map(key))
  for (const selection of selections) {
    if (!valid(selection) || seen.has(key(selection))) continue
    seen.add(key(selection))
    entries.push({ source: selection.source, id: selection.id })
  }
  return entries
}

export function queueImports(env, selections) {
  const entries = mergeImportQueue(readImportStore(env).queue, selections)
  writeSettings({ sessionImportQueue: entries }, env)
  return entries
}

export function importLedger(env) {
  return {
    async has(source, id, sessionId) {
      return readImportStore(env).imports.some((entry) => entry.source === source && entry.id === id && entry.sessionId === sessionId)
    },
    async record({ source, id, sessionId }) {
      const current = readImportStore(env).imports
      if (current.some((entry) => entry.source === source && entry.id === id && entry.sessionId === sessionId)) return
      writeSettings({ sessionImports: [...current.filter((entry) => entry.source !== source || entry.id !== id), { source, id, sessionId }] }, env)
    },
  }
}

export function finishQueuedImports(env, selections, result) {
  const attempted = new Set(selections.map(key))
  const queue = readImportStore(env).queue.filter((entry) => !attempted.has(key(entry)))
  writeSettings({ sessionImportQueue: queue, sessionImportStatus: { ...result, completedAt: Date.now() } }, env)
}

export function recordImportStatus(env, result) {
  writeSettings({ sessionImportStatus: { ...result, completedAt: Date.now() } }, env)
}
