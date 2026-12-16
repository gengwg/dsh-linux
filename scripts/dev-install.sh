#!/bin/sh
# Copy the bundle and local plugins into runtime/, then regenerate presets from
# that installed runtime. Run after changing bundle/, plugins/ or session-nav/.
set -eu
cd "$(dirname "$0")/.."
cd runtime
# npm treats an unchanged version as up to date; drop the copies to refresh them.
rm -rf node_modules/dsh-linux-bundle node_modules/dsh-linux-plugins node_modules/dsh-session-nav
npm install --install-links --ignore-scripts --no-audit --no-fund --loglevel=error
cd ..
node bundle/scripts/gen-presets.mjs runtime bundle/generated/presets.patch.yml
# npm copied the bundle before generation; keep its runtime preset copy in sync.
cp bundle/generated/presets.patch.yml runtime/node_modules/dsh-linux-bundle/generated/presets.patch.yml
node scripts/patch-account-launcher.mjs runtime
node scripts/patch-session-title.mjs runtime
node scripts/patch-workspace-activity-order.mjs runtime
