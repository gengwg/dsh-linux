// ES module view of settings.cjs, which holds the logic (see the note there).
import settings from './settings.cjs'
import { HttpError, json, readJsonValue } from './agent-session-import/protocol.js'

export const { grafanaUrl, isHostName, oncallSettings, PROVIDERS, DEFAULT_MODEL, detectProvider, settingsPath, readSettings, writeSettings, typeToFocusSettings, writeTypeToFocusSettings, ollamaRoute, llmProviders, defaultModel, DEFAULT_COMPACTION_SETTINGS, compactionSettings, compactionSettingsStatus, writeCompactionSettings, DEFAULT_PROMPT_SUGGESTION_SETTINGS, promptSuggestionSettings, promptSuggestionSettingsStatus, validatePromptSuggestionSettings, writePromptSuggestionSettings, PromptSuggestionSettingsValidationError, DEFAULT_MODEL_FAVORITES_SETTINGS, MODEL_FAVORITE_LIMIT, modelFavoritesSettingsStatus, validateModelFavoritesSettings, writeModelFavoritesSettings, ModelFavoritesSettingsValidationError } = settings

export const name = 'dsh-linux-compaction-settings'
export const inject = ['connection']
export const COMPACTION_SETTINGS_PATH = '/api/dsh-linux-settings/compaction'
export const TYPE_TO_FOCUS_SETTINGS_PATH = '/api/dsh-linux-settings/type-to-focus'

const errorText = (error) => error instanceof Error ? error.message : String(error)

export function createCompactionSettingsFetch({ env = process.env } = {}) {
  return async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path !== COMPACTION_SETTINGS_PATH) return json({ error: 'not found' }, 404)
      if (request.method === 'GET') return json(compactionSettingsStatus(env))
      if (request.method !== 'PUT') return json({ error: 'method not allowed' }, 405)
      const value = await readJsonValue(request)
      let compaction
      try { compaction = writeCompactionSettings(value, env) } catch (error) {
        if (error instanceof settings.CompactionSettingsValidationError) throw new HttpError(400, errorText(error))
        throw error
      }
      return json({ saved: true, restartRequired: true, compaction })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('dsh-linux compaction settings route failed', error)
      return json({ error: status === 500 ? 'Unable to read or save compaction settings. Try again.' : errorText(error) }, status)
    }
  }
}

export function createTypeToFocusSettingsFetch({ env = process.env } = {}) {
  return async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path !== TYPE_TO_FOCUS_SETTINGS_PATH) return json({ error: 'not found' }, 404)
      if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405)
      return json(typeToFocusSettings(env))
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('dsh-linux type-to-focus settings route failed', error)
      return json({ error: status === 500 ? 'Unable to read typing settings. Try again.' : errorText(error) }, status)
    }
  }
}

export function apply(ctx) {
  const fetch = createCompactionSettingsFetch()
  const typeToFocusFetch = createTypeToFocusSettingsFetch()
  // The shared connection enforces Host/Origin checks, credentials, and owner-only peers.
  const disposeCompaction = ctx.effect(() => ctx.connection.fetch.register({
    path: COMPACTION_SETTINGS_PATH,
    methods: ['GET', 'PUT'],
    requestBody: 'buffered',
    fetch,
  }), 'dsh-linux compaction settings route')
  const disposeTypeToFocus = ctx.effect(() => ctx.connection.fetch.register({
    path: TYPE_TO_FOCUS_SETTINGS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: typeToFocusFetch,
  }), 'dsh-linux type-to-focus settings route')
  return () => {
    disposeCompaction?.()
    disposeTypeToFocus?.()
  }
}
