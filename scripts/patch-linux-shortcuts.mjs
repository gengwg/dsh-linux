import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-shortcuts'

// DSH's web profile for Linux leaves its desktop keys unbound because a browser
// keeps them. The Electron shell delivers them to the page, so allow the five
// it already handles and make them the editable defaults in Settings.
const LINUX_WEB_DEFAULTS = `const linuxWebDefaults: Readonly<Record<string, ShortcutBinding>> = {
  'session.new': { code: 'KeyN', modifiers: ['primary'] },
  'sidebar.left.toggle': { code: 'KeyB', modifiers: ['primary'] },
  'session.search': { code: 'KeyK', modifiers: ['primary'] },
  'workspace.add': { code: 'KeyO', modifiers: ['primary'] },
  'settings.open': { code: 'Comma', modifiers: ['primary'] },
}

`

const LINUX_WEB_DEFAULTS_JS = `const linuxWebDefaults = {
	"session.new": { code: "KeyN", modifiers: ["primary"] },
	"sidebar.left.toggle": { code: "KeyB", modifiers: ["primary"] },
	"session.search": { code: "KeyK", modifiers: ["primary"] },
	"workspace.add": { code: "KeyO", modifiers: ["primary"] },
	"settings.open": { code: "Comma", modifiers: ["primary"] }
};
`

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
  if (platform === 'linux' && binding.modifiers.length === 1 && binding.modifiers[0] === 'control'
    && ['KeyN', 'KeyB', 'KeyK', 'KeyO', 'Comma'].includes(binding.code)) return true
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
      after: `${LINUX_WEB_DEFAULTS}export function resolveShortcutDefault(definition: ShortcutDefinition, runtime: ShortcutRuntime,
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
	if (platform === "linux" && binding.modifiers.length === 1 && binding.modifiers[0] === "control" && ["KeyN", "KeyB", "KeyK", "KeyO", "Comma"].includes(binding.code)) return true;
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
      after: `${LINUX_WEB_DEFAULTS_JS}function resolveShortcutDefault(definition, runtime, platform) {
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
      after: '}if(platform===`linux`&&binding.modifiers.length===1&&binding.modifiers[0]===`control`&&[`KeyN`,`KeyB`,`KeyK`,`KeyO`,`Comma`].includes(binding.code))return true;return[{code:`Slash`,modifiers:[`primary`]},{code:`Comma`,modifiers:[`primary`,`shift`]},{code:`Period`,modifiers:[`primary`,`shift`]}].some(candidate=>bindingKey(binding)===bindingKey(normalizeBinding(candidate,platform)))}',
    },
    {
      name: 'Linux Web desktop defaults',
      before: 'function resolveShortcutDefault(definition,runtime,platform){return definition.defaults[`${runtime}:${platform}`]}',
      after: 'const linuxWebDefaults={"session.new":{code:"KeyN",modifiers:["primary"]},"sidebar.left.toggle":{code:"KeyB",modifiers:["primary"]},"session.search":{code:"KeyK",modifiers:["primary"]},"workspace.add":{code:"KeyO",modifiers:["primary"]},"settings.open":{code:"Comma",modifiers:["primary"]}};function resolveShortcutDefault(definition,runtime,platform){const explicit=definition.defaults[`${runtime}:${platform}`];if(explicit!==void 0)return explicit;return runtime===`web`&&platform===`linux`?linuxWebDefaults[definition.id]:void 0}',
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
