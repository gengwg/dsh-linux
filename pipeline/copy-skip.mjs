// Directory names left out of the pipeline's scratch copy of the repo.
// Shared by upgrade.mjs and pipeline/test/pipeline.test.mjs so the two copies stay in sync.
export const COPY_SKIP = ['node_modules', 'dist', 'vendor', '.git', '.cache', 'tmp']
