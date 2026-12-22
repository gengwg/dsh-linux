import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-shortcuts'

// DSH's web profile for Linux leaves its desktop keys unbound because a browser
// keeps them. The dsh-linux runtime only runs inside its Electron shell, so
// allow the desktop keys it handles and make them the editable defaults in
// Settings.
export const LINUX_DESKTOP_DEFAULTS = {
  'session.new': { code: 'KeyN', modifiers: ['primary'] },
  'sidebar.left.toggle': { code: 'KeyB', modifiers: ['primary'] },
  'session.search': { code: 'KeyK', modifiers: ['primary'] },
  'workspace.add': { code: 'KeyO', modifiers: ['primary'] },
  'session.rename': { code: 'KeyG', modifiers: ['primary', 'alt'] },
  'session.fork': { code: 'KeyF', modifiers: ['primary', 'alt'] },
  'session.archive': { code: 'Comma', modifiers: ['primary', 'shift'] },
  'settings.open': { code: 'Comma', modifiers: ['primary'] },
  'workspace.openLocal': { code: 'KeyO', modifiers: ['primary', 'alt'] },
  'sidebar.right.toggle': { code: 'KeyB', modifiers: ['primary', 'alt'] },
}
const MODIFIER_ORDER = ['control', 'alt', 'shift', 'meta']
// Must produce the same canonical modifier order and key order as upstream bindingKey().
const linuxWebAllowedKey = ({ code, modifiers }) => {
  const physical = modifiers.map(modifier => modifier === 'primary' ? 'control' : modifier)
  return [...MODIFIER_ORDER.filter(modifier => physical.includes(modifier)), code].join('+')
}
const ALLOWED_KEYS = Object.values(LINUX_DESKTOP_DEFAULTS).map(linuxWebAllowedKey)
const TS_MODIFIERS = modifiers => `[${modifiers.map(modifier => `'${modifier}'`).join(', ')}]`
const JS_MODIFIERS = modifiers => `[${modifiers.map(modifier => `"${modifier}"`).join(', ')}]`
const MINIFIED_MODIFIERS = modifiers => `[${modifiers.map(modifier => `"${modifier}"`).join(',')}]`

const TS_DEFAULTS = `const linuxWebDefaults: Readonly<Record<string, ShortcutBinding>> = {
${Object.entries(LINUX_DESKTOP_DEFAULTS)
  .map(([id, { code, modifiers }]) => `  '${id}': { code: '${code}', modifiers: ${TS_MODIFIERS(modifiers)} },`).join('\n')}
}

`

const JS_DEFAULTS = `const linuxWebDefaults = {
${Object.entries(LINUX_DESKTOP_DEFAULTS)
  .map(([id, { code, modifiers }]) => `\t"${id}": { code: "${code}", modifiers: ${JS_MODIFIERS(modifiers)} },`).join('\n')}
};
`

const MINIFIED_DEFAULTS = `const linuxWebDefaults={${Object.entries(LINUX_DESKTOP_DEFAULTS)
  .map(([id, { code, modifiers }]) => `"${id}":{code:"${code}",modifiers:${MINIFIED_MODIFIERS(modifiers)}}`).join(',')}};`
const TS_ALLOWED_KEYS = ALLOWED_KEYS.map(key => `'${key}'`).join(', ')
const JS_ALLOWED_KEYS = ALLOWED_KEYS.map(key => `"${key}"`).join(', ')
const MINIFIED_ALLOWED_KEYS = ALLOWED_KEYS.map(key => '`' + key + '`').join(',')

export const LINUX_SHORTCUT_EDITS = {
  'src/binding.ts': [
    {
      name: 'Linux Web desktop combos',
      before: `  return [
    { code: 'Slash', modifiers: ['primary'] as const },
    { code: 'Comma', modifiers: ['primary', 'shift'] as const },
    { code: 'Period', modifiers: ['primary', 'shift'] as const },
  ].some(candidate => bindingKey(binding) === bindingKey(normalizeBinding(candidate, platform)))`,
      after: `  // DSH for Linux runs the page in Electron, where these desktop keys reach the
  // app; upstream's Linux Web profile keeps only the browser-safe three above.
  // normalizeBinding has already expanded primary to control on Linux.
  if (platform === 'linux' && [${TS_ALLOWED_KEYS}].includes(bindingKey(binding))) return true
  return [
    { code: 'Slash', modifiers: ['primary'] as const },
    { code: 'Comma', modifiers: ['primary', 'shift'] as const },
    { code: 'Period', modifiers: ['primary', 'shift'] as const },
  ].some(candidate => bindingKey(binding) === bindingKey(normalizeBinding(candidate, platform)))`,
    },
  ],
  'src/configuration.ts': [
    {
      name: 'Linux Web desktop defaults',
      before: `export function resolveShortcutDefault(definition: ShortcutDefinition, runtime: ShortcutRuntime,
  platform: ShortcutPlatform): ShortcutBinding | undefined {
  return definition.defaults[\`\${runtime}:\${platform}\`]
}`,
      after: `${TS_DEFAULTS}export function resolveShortcutDefault(definition: ShortcutDefinition, runtime: ShortcutRuntime,
  platform: ShortcutPlatform): ShortcutBinding | undefined {
  return definition.defaults[\`\${runtime}:\${platform}\`]
    ?? (runtime === 'web' && platform === 'linux' ? linuxWebDefaults[definition.id] : undefined)
}`,
    },
  ],
  'lib/protocol.js': [
    {
      name: 'Linux Web desktop combos',
      before: `	}
	return [
		{
			code: "Slash",
			modifiers: ["primary"]
		},`,
      after: `	}
	// DSH for Linux's Electron shell owns these desktop keys; normalizeBinding
	// has already expanded primary to control on Linux.
	if (platform === "linux" && [${JS_ALLOWED_KEYS}].includes(bindingKey(binding))) return true;
	return [
		{
			code: "Slash",
			modifiers: ["primary"]
		},`,
    },
    {
      name: 'Linux Web desktop defaults',
      before: `function resolveShortcutDefault(definition, runtime, platform) {
	return definition.defaults[\`\${runtime}:\${platform}\`];
}`,
      after: `${JS_DEFAULTS}function resolveShortcutDefault(definition, runtime, platform) {
	const explicit = definition.defaults[\`\${runtime}:\${platform}\`];
	if (explicit !== void 0) return explicit;
	return runtime === "web" && platform === "linux" ? linuxWebDefaults[definition.id] : void 0;
}`,
    },
  ],
  'lib/client.js': [
    {
      name: 'Linux Web desktop combos',
      before: '}return[{code:`Slash`,modifiers:[`primary`]},{code:`Comma`,modifiers:[`primary`,`shift`]},{code:`Period`,modifiers:[`primary`,`shift`]}].some(candidate=>bindingKey(binding)===bindingKey(normalizeBinding(candidate,platform)))}',
      after: '}if(platform===`linux`&&[' + MINIFIED_ALLOWED_KEYS + '].includes(bindingKey(binding)))return true;return[{code:`Slash`,modifiers:[`primary`]},{code:`Comma`,modifiers:[`primary`,`shift`]},{code:`Period`,modifiers:[`primary`,`shift`]}].some(candidate=>bindingKey(binding)===bindingKey(normalizeBinding(candidate,platform)))}',
    },
    {
      name: 'Linux Web desktop defaults',
      before: 'function resolveShortcutDefault(definition,runtime,platform){return definition.defaults[`${runtime}:${platform}`]}',
      after: MINIFIED_DEFAULTS + 'function resolveShortcutDefault(definition,runtime,platform){const explicit=definition.defaults[`${runtime}:${platform}`];if(explicit!==void 0)return explicit;return runtime===`web`&&platform===`linux`?linuxWebDefaults[definition.id]:void 0}',
    },
  ],
}

function transform(text, edits, file, version) {
  for (const edit of edits) {
    // Insertion edits keep their anchor in the replacement, so the anchor also
    // appears inside the applied text and counts cannot ignore it.
    const inAfter = edit.after.split(edit.before).length - 1
    const count = text.split(edit.before).length - 1
    const afterCount = text.split(edit.after).length - 1
    if (afterCount === 1 && count === inAfter) continue
    if (afterCount === 1) throw new Error(`${file}: ${edit.name} mixed pristine and replacement blocks (${version})`)
    if (afterCount > 1) throw new Error(`${file}: ${edit.name} replacement matched ${afterCount} times (${version})`)
    if (count === 1) {
      text = text.replace(edit.before, () => edit.after)
      continue
    }
    if (count === 0) throw new Error(`${file}: ${edit.name} anchor not found (${version})`)
    throw new Error(`${file}: ${edit.name} anchor matched ${count} times (${version})`)
  }
  return text
}

/** Give the Linux Web shortcut profile its desktop defaults and recordable combinations. */
export function patchLinuxShortcuts(runtimeRoot, writeFile = writeFileSync) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const version = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version
  const updates = new Map()
  const originals = new Map()
  for (const [relative, edits] of Object.entries(LINUX_SHORTCUT_EDITS)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    originals.set(path, original)
    const updated = transform(original, edits, relative, version)
    updates.set(path, updated)
  }
  const written = []
  try {
    for (const [path, text] of updates) {
      written.push(path)
      writeFile(path, text)
    }
  } catch (error) {
    const rollbackErrors = []
    for (const path of written) {
      try { writeFile(path, originals.get(path)) } catch (rollbackError) { rollbackErrors.push({ path, error: rollbackError }) }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors.map(({ error }) => error)], `Linux shortcut patch rollback failed for: ${rollbackErrors.map(({ path }) => path).join(', ')}; reinstall the pinned upstream package before re-running dev-install.sh to restore the runtime`)
    }
    throw error
  }
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : ''
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchLinuxShortcuts(runtimeRoot)
    console.log(`Patched Linux shortcut defaults in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
