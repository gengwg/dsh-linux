// ES module view of settings.cjs, which holds the logic (see the note there).
import settings from './settings.cjs'

export const { grafanaUrl, isHostName, oncallSettings, PROVIDERS, DEFAULT_MODEL, detectProvider, settingsPath, readSettings, writeSettings, ollamaRoute, llmProviders, defaultModel, DEFAULT_COMPACTION_SETTINGS, compactionSettings, validateCompactionSettings, writeCompactionSettings } = settings
