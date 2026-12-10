const { cpSync, existsSync, lstatSync, realpathSync, rmSync, unlinkSync } = require('node:fs')
const { join } = require('node:path')

const REQUIRED = [
  '@deepseek-ai/dsh/lib/bin.js',
  'dsh-linux-plugins/src/settings.js',
  'dsh-linux-bundle/cordis.patch.yml',
]

function copyRuntime(src, dest) {
  const source = realpathSync(src)
  for (const file of REQUIRED) {
    if (!existsSync(join(source, file))) throw new Error(`runtime/node_modules is missing ${file}; run scripts/dev-install.sh first`)
  }
  cpSync(source, dest, { recursive: true, verbatimSymlinks: true, dereference: false })
  for (const packageName of ['dsh-linux-bundle', 'dsh-linux-plugins']) {
    const packageDest = join(dest, packageName)
    if (lstatSync(packageDest).isSymbolicLink()) unlinkSync(packageDest)
    else rmSync(packageDest, { recursive: true, force: true })
    cpSync(join(source, packageName), packageDest, { recursive: true, dereference: true })
  }
  for (const file of REQUIRED) {
    if (!existsSync(join(dest, file))) throw new Error(`packaged runtime is missing ${file}`)
  }
}

module.exports = { copyRuntime }
