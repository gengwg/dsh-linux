// Packages a pipeline build lets move to the newest version in range instead of
// keeping the last shipped lockfile's pin. Every upstream (@deepseek-ai) package
// moves with dsh: a stale one left at the top level would shadow dsh's own copy.
// pi-ai carries the static model catalogs of the built-in providers (OpenRouter
// and others), so a pinned copy hides every model added since.
const FOLLOWED = /(^|\/)node_modules\/(@deepseek-ai\/[^/]+|@earendil-works\/pi-ai)$/

export function dropFollowed(lock) {
  const packages = Object.fromEntries(Object.entries(lock.packages ?? {}).filter(([key]) => !FOLLOWED.test(key)))
  return { ...lock, packages }
}
