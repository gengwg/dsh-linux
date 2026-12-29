// Directory names left out of the pipeline's scratch copy of the repo.
// Shared by upgrade.mjs and pipeline/test/pipeline.test.mjs so the two copies stay in sync.
export const COPY_SKIP = ['node_modules', 'dist', 'vendor', '.git', '.cache', 'tmp']
const GLOBAL_COPY_SKIP = new Set(COPY_SKIP.slice(0, 4))
const ROOT_COPY_SKIP = new Set(COPY_SKIP.slice(4))

export function copySkipped(repo, src) {
  const relative = src.slice(repo.length + 1)
  return GLOBAL_COPY_SKIP.has(src.split('/').pop()) || ROOT_COPY_SKIP.has(relative.split('/')[0])
}
