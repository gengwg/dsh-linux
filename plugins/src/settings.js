// ES module view of settings.cjs, which holds the logic (see the note there).
import settings from './settings.cjs'
import { HttpError, json, readJsonValue } from './agent-session-import/protocol.js'

export const { grafanaUrl, isHostName, oncallSettings, PROVIDERS, DEFAULT_MODEL, detectProvider, settingsPath, readSettings, writeSettings, ollamaRoute, llmProviders, defaultModel, DEFAULT_COMPACTION_SETTINGS, compactionSettings, validateCompactionSettings, writeCompactionSettings } = settings

export const name = 'dsh-linux-compaction-settings'
export const inject = ['connection']
export const COMPACTION_SETTINGS_PATH = '/api/dsh-linux-settings/compaction'

const errorText = (error) => error instanceof Error ? error.message : String(error)

export function createCompactionSettingsFetch({ env = process.env } = {}) {
  return async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path !== COMPACTION_SETTINGS_PATH) return json({ error: 'not found' }, 404)
      if (request.method === 'GET') return json(compactionSettings(env))
      if (request.method !== 'PUT') return json({ error: 'method not allowed' }, 405)
      const value = await readJsonValue(request)
      let candidate
      try { candidate = validateCompactionSettings(value) } catch (error) { throw new HttpError(400, errorText(error)) }
      const compaction = writeCompactionSettings(candidate, env)
      return json({ saved: true, restartRequired: true, compaction })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('dsh-linux compaction settings route failed', error)
      return json({ error: status === 500 ? 'Unable to read or save compaction settings. Try again.' : errorText(error) }, status)
    }
  }
}

export function apply(ctx) {
  const fetch = createCompactionSettingsFetch()
  return ctx.effect(() => ctx.connection.fetch.register({
    path: COMPACTION_SETTINGS_PATH,
    methods: ['GET', 'PUT'],
    requestBody: 'buffered',
    fetch,
  }), 'dsh-linux compaction settings route')
}
