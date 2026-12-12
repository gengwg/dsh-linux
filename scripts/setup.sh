#!/bin/sh
# Set up a fresh checkout for development and `npm test`, the same way CI does.
set -eu
cd "$(dirname "$0")/.."
# npm run passes a user .npmrc allow-scripts on as npm_config_allow_scripts, which npm 11
# rejects in a nested project install (EALLOWSCRIPTS). Nested npm still reads .npmrc itself.
unset npm_config_allow_scripts
# gen-presets (in dev-install.sh) reads yaml from runtime/node_modules.
[ -d runtime/node_modules/yaml ] || npm --prefix runtime install --install-links --ignore-scripts --no-audit --no-fund --loglevel=error
node scripts/fetch-vendor.mjs
./scripts/dev-install.sh
npm --prefix shell install
# Electron's own install script downloads the binary; it does not run when npm skips scripts.
[ -x shell/node_modules/electron/dist/electron ] || node shell/node_modules/electron/install.js
[ -e plugins/node_modules ] || ln -sfn ../runtime/node_modules plugins/node_modules
