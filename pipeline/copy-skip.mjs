// Directory names left out of the pipeline's scratch copy of the repo.
// Shared by upgrade.mjs and pipeline/test/pipeline.test.mjs so the two copies stay in sync.
const GLOBAL_COPY_SKIP = new Set(['node_modules', 'dist', 'vendor', '.git'])
const ROOT_COPY_SKIP = new Set(['.cache', 'tmp'])
export const COPY_SKIP = [...GLOBAL_COPY_SKIP, ...ROOT_COPY_SKIP]

export function copySkipped(repo, src) {
  if (src === repo) return false
  const relative = src.slice(repo.length + 1)
  return GLOBAL_COPY_SKIP.has(src.split('/').pop()) || ROOT_COPY_SKIP.has(relative.split('/')[0])
}
