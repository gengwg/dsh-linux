// Host route for the composer model picker's shared favorite-model list.
import settings from './settings.cjs'
import { HttpError, json, readJsonValue } from './agent-session-import/protocol.js'

export const { DEFAULT_MODEL_FAVORITES_SETTINGS, MODEL_FAVORITE_LIMIT, modelFavoritesSettingsStatus, validateModelFavoritesSettings, writeModelFavoritesSettings, ModelFavoritesSettingsValidationError } = settings

export const name = 'dsh-linux-model-favorites'
export const inject = ['connection']
export const MODEL_FAVORITES_SETTINGS_PATH = '/api/dsh-linux-settings/model-favorites'

const errorText = (error) => error instanceof Error ? error.message : String(error)

export function createModelFavoritesFetch({ env = process.env } = {}) {
  return async (request) => {
    try {
      const path = new URL(request.url).pathname
      if (path !== MODEL_FAVORITES_SETTINGS_PATH) return json({ error: 'not found' }, 404)
      if (request.method === 'GET') return json(modelFavoritesSettingsStatus(env))
      if (request.method !== 'PUT') return json({ error: 'method not allowed' }, 405)
      const value = await readJsonValue(request)
      let modelFavorites
      try { modelFavorites = writeModelFavoritesSettings(value, env) } catch (error) {
        if (error instanceof settings.ModelFavoritesSettingsValidationError) throw new HttpError(400, errorText(error))
        throw error
      }
      return json({ saved: true, modelFavorites })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('dsh-linux model favorites settings route failed', error)
      return json({ error: status === 500 ? 'Unable to read or save model favorites. Try again.' : errorText(error) }, status)
    }
  }
}

export function apply(ctx) {
  const fetch = createModelFavoritesFetch()
  // The shared connection enforces Host/Origin checks, credentials, and owner-only peers.
  return ctx.effect(() => ctx.connection.fetch.register({
    path: MODEL_FAVORITES_SETTINGS_PATH,
    methods: ['GET', 'PUT'],
    requestBody: 'buffered',
    fetch,
  }), 'dsh-linux model favorites settings route')
}
