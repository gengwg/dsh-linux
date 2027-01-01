// Packages a pipeline build lets move to the newest version in range instead of
// keeping the last shipped lockfile's pin. Every upstream (@deepseek-ai) package
// moves with dsh: a stale one left at the top level would shadow dsh's own copy.
// pi-ai carries the static model catalogs of the built-in providers (OpenRouter
// and others), so a pinned copy hides every model added since.
// Local file: packages (the bundle, our plugins) go too: their entries record
// the dependencies from the last install, and npm would trust those over the
// package.json the pipeline just pinned to the candidate.
// dsh-noca stays at the version package.json names, but npm ignores the override
// of its dsh peer while the lockfile still has its entry.
// With `follow: false` the upstream pins stay too; only local packages go.
const FOLLOWED = /(^|\/)node_modules\/(@deepseek-ai\/[^/]+|@earendil-works\/pi-ai|dsh-noca)$/

export function dropFollowed(lock, { follow = true } = {}) {
  const packages = Object.fromEntries(Object.entries(lock.packages ?? {})
    .filter(([key, entry]) => !(follow && FOLLOWED.test(key)) && !entry.resolved?.startsWith('file:')))
  return { ...lock, packages }
}
