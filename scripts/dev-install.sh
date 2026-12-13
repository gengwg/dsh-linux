#!/bin/sh
# Regenerate the presets and copy the bundle and local plugins into runtime/, the
# way the package ships them. Run after changing bundle/, plugins/ or session-nav/.
set -eu
cd "$(dirname "$0")/.."
node bundle/scripts/gen-presets.mjs runtime bundle/generated/presets.patch.yml
cd runtime
# npm treats an unchanged version as up to date; drop the copies to refresh them.
rm -rf node_modules/dsh-linux-bundle node_modules/dsh-linux-plugins node_modules/dsh-session-nav
npm install --install-links --ignore-scripts --no-audit --no-fund --loglevel=error
cd ..
node scripts/patch-account-launcher.mjs runtime
