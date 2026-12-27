// Curated source resolution and deterministic plugin index generation.
//
// `curated.json` is the admission repository of record: which package and exact
// source dsh-linux is willing to offer, plus the identity and review facts the
// generator re-checks. This module turns each entry into a format-1 npm/Git
// source, merges only that admitted history with the candidates that passed
// dsh's preflight (`offered`), and writes a byte-stable JSON document validated
// by the candidate runtime's own `parseMarketIndex`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const INDEX_URL = 'https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json'
const INDEX_TITLE = 'DSH Linux Curated'
const INDEX_DESCRIPTION = 'Community-reviewed plugins maintained by the dsh-linux project. Admission is not a security audit; install still requires DSH confirmation and compatibility checks.'

// The format-1 source identity independent of version: the admitted npm
// registry, or the Git repository plus package directory, never the commit.
function channelOf(source) {
  if (source.type === 'npm') return `npm${source.registry ? `:${source.registry}` : ''}`
  return `git:${source.url}${source.path ? `#${source.path}` : ''}`
}

// An npm author value (string or { name }) normalized to a string.
function normalizeAuthor(author) {
  if (author == null) return undefined
  if (typeof author === 'string') return author
  if (typeof author === 'object' && typeof author.name === 'string' && author.name) return author.name
  return undefined
}

// A package repository value normalized to the display-only format-1 form: the
// web page URL, not npm's `git+` install form.
function normalizeRepository(repository) {
  if (repository == null) return undefined
  const url = typeof repository === 'string' ? repository : repository.url
  if (typeof url !== 'string') return undefined
  const clean = url.replace(/^git\+/, '').replace(/\.git$/, '')
  if (!/^https?:\/\//.test(clean)) return undefined
  const directory = typeof repository === 'object' && typeof repository.directory === 'string' ? repository.directory : undefined
  return directory ? { url: clean, directory } : { url: clean }
}

// The install spec for one format-1 version, matching upstream
// `marketInstallTarget`: `name@version` for npm, and a `git+https` URL pinned to
// the commit (with pnpm's `path:` parameter for a package directory) for Git.
function installSpec(name, version, source) {
  if (source.type === 'npm') return `${name}@${version}`
  const base = source.url.endsWith('.git') ? source.url : `${source.url}.git`
  return `git+${base}#${source.commit}${source.path ? `&path:/${source.path}` : ''}`
}

// Resolve one curated entry to its exact identity. A local `path` fixture may be
// preflight-checked by the pipeline but is never a publishable index source.
export function curatedSource(entry, candidate) {
  const name = entry.package
  if (entry.path) return { name, publishable: false }
  const version = entry.version === 'match-dsh' ? candidate : entry.version
  if (entry.source) {
    const source = { type: 'git', url: entry.source.url, commit: entry.source.commit, ...(entry.source.path ? { path: entry.source.path } : {}) }
    return { name, version, spec: installSpec(name, version, source), source, channel: channelOf(source) }
  }
  const source = { type: 'npm', ...(entry.registry && entry.registry !== 'https://registry.npmjs.org' ? { registry: entry.registry } : {}) }
  return { name, version, spec: `${name}@${version}`, source, channel: channelOf(source) }
}

// The previous generated index's raw JSON, when one already exists under `work`.
function previousIndex(work) {
  const file = join(work, 'packaging/plugin-index.json')
  if (!existsSync(file)) return undefined
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  return Array.isArray(raw?.plugins) ? raw : undefined
}

// Resolve an npm current candidate against the registry and return its display
// metadata plus publish evidence. The registry's name and version must match the
// curated identity, and the publish time must exist, or nothing is published.
function resolveNpm(npm, resolved) {
  const r = npm(['view', resolved.spec, '--json'])
  if (r.status !== 0 || !r.stdout.trim()) throw new Error(`npm view ${resolved.spec} failed: ${(r.stderr ?? '').slice(-400)}`)
  const doc = JSON.parse(r.stdout)
  if (doc.name !== resolved.name) throw new Error(`npm returned package name ${JSON.stringify(doc.name)}, not ${resolved.name}`)
  if (doc.version !== resolved.version) throw new Error(`npm returned version ${JSON.stringify(doc.version)} for ${resolved.spec}`)
  const publishTimestamp = Math.floor(Date.parse(doc?.time?.[resolved.version]) / 1000)
  if (!Number.isInteger(publishTimestamp) || !(publishTimestamp >= 0)) throw new Error(`npm returned no publish time for ${resolved.spec}`)
  const description = typeof doc.description === 'string' ? doc.description : undefined
  const author = normalizeAuthor(doc.author)
  const homepage = typeof doc.homepage === 'string' ? doc.homepage : undefined
  const repository = normalizeRepository(doc.repository)
  const keywords = Array.isArray(doc.keywords) ? doc.keywords.filter((k) => typeof k === 'string') : []
  const engines = typeof doc.engines?.dsh === 'string' ? { dsh: doc.engines.dsh } : undefined
  return { publishTimestamp, description, author, homepage, repository, keywords, engines }
}

// The display metadata and evidence for one plugin's current offered version.
function currentMetadata(entry, resolved, npm) {
  if (entry.source) {
    return {
      publishTimestamp: entry.publishTimestamp,
      description: typeof entry.description === 'string' ? entry.description : undefined,
      author: normalizeAuthor(entry.author),
      homepage: typeof entry.homepage === 'string' ? entry.homepage : undefined,
      repository: normalizeRepository({ url: entry.repository }),
      keywords: [],
      engines: entry.engines && typeof entry.engines.dsh === 'string' ? { dsh: entry.engines.dsh } : undefined,
    }
  }
  const meta = resolveNpm(npm, resolved)
  // An official match-dsh release without its own range is offered only to the
  // dsh it shipped with; otherwise retained history would reach every dsh.
  const curatedEngines = typeof entry.engines?.dsh === 'string' ? { dsh: entry.engines.dsh } : undefined
  const engines = meta.engines ?? curatedEngines ?? (entry.version === 'match-dsh' ? { dsh: resolved.version } : undefined)
  return { ...meta, engines }
}

// The display metadata of the previous index's copy of a plugin, reused when a
// failed current candidate leaves only retained history behind.
function previousDisplay(plugin) {
  if (!plugin) return {}
  const keywords = Array.isArray(plugin.metadata?.keywords) ? plugin.metadata.keywords.filter((k) => typeof k === 'string') : []
  return {
    title: typeof plugin.title === 'string' ? plugin.title : undefined,
    description: typeof plugin.description === 'string' ? plugin.description : undefined,
    author: typeof plugin.author === 'string' ? plugin.author : undefined,
    homepage: typeof plugin.homepage === 'string' ? plugin.homepage : undefined,
    repository: normalizeRepository(plugin.repository),
    keywords,
  }
}

// Generate the index at `work/packaging/plugin-index.json` and return
// `{ path, plugins }`. The candidate runtime's validator owns the format rules:
// it is imported from under `work`, exactly as the pipeline's scratch tree lays
// it out after installing the candidate. `curated` is the admission object the
// pipeline already read and preflight-checked; the file under `work` is only a
// fallback for callers that have none.
export async function generatePluginIndex({ work, candidate, offered, npm, curated = JSON.parse(readFileSync(join(work, 'packaging/curated.json'), 'utf8')) }) {
  const offeredSpecs = new Set(offered)
  const upstreamPath = join(work, 'runtime/node_modules/@deepseek-ai/dsh-plugin-market-index/lib/index.js')
  if (!existsSync(upstreamPath)) throw new Error(`upstream validator not found under ${upstreamPath}`)
  const { parseMarketIndex, marketInstallTarget } = await import(pathToFileURL(upstreamPath).href)
  const { default: semver } = await import(pathToFileURL(join(work, 'runtime/node_modules/semver/index.js')).href)
  const previous = previousIndex(work)

  const plugins = []
  for (const entry of curated.plugins) {
    const resolved = curatedSource(entry, candidate)
    if (resolved.publishable === false) continue
    const isCurrent = offeredSpecs.has(resolved.spec)

    // Retain admitted history: keep versions whose source channel still matches
    // the curated entry, dropping any historical copy of the version under test
    // (its inclusion is decided by `offered`, never by history). The exception
    // is a refused version whose range already excludes this candidate: installed
    // apps on older dsh read this same file, and newer ones refuse the range.
    const previousPlugin = previous?.plugins?.find((p) => p.name === entry.package)
    const olderDshOnly = (v) => !isCurrent && v.source.commit === resolved.source.commit
      && typeof v.engines?.dsh === 'string' && !semver.satisfies(candidate, v.engines.dsh, { includePrerelease: true })
    const versions = (previousPlugin?.versions ?? []).filter((v) => channelOf(v.source) === resolved.channel
      && (v.version !== resolved.version || olderDshOnly(v)))

    const display = isCurrent
      ? { ...currentMetadata(entry, resolved, npm), title: entry.source && typeof entry.title === 'string' ? entry.title : undefined }
      : previousDisplay(previousPlugin)

    if (isCurrent) {
      versions.unshift({ version: resolved.version, publishTimestamp: display.publishTimestamp, source: resolved.source, ...(display.engines ? { engines: display.engines } : {}) })
    }

    if (versions.length === 0) continue
    plugins.push({
      name: entry.package,
      ...(display.title ? { title: display.title } : {}),
      ...(display.description ? { description: display.description } : {}),
      ...(display.author ? { author: display.author } : {}),
      ...(display.homepage ? { homepage: display.homepage } : {}),
      ...(display.repository ? { repository: display.repository } : {}),
      metadata: { keywords: display.keywords ?? [], labels: [], sortKeys: {} },
      versions,
    })
  }

  const document = { format: 1, title: INDEX_TITLE, description: INDEX_DESCRIPTION, plugins }
  // The runtime's validator drops unknown fields, fills absent groups, and sorts
  // versions by descending SemVer; writing its output keeps the document valid
  // and byte-stable. Every version must also name a valid install target.
  const validated = parseMarketIndex(document, INDEX_URL)
  for (const plugin of validated.plugins) {
    for (const version of plugin.versions) marketInstallTarget(plugin.name, version)
  }
  const path = join(work, 'packaging/plugin-index.json')
  writeFileSync(path, `${JSON.stringify(validated, null, 2)}\n`)
  return { path, plugins: validated.plugins }
}
