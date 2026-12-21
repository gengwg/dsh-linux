#!/bin/sh
# Copy the bundle and local plugins into runtime/, then regenerate presets from
# that installed runtime. Run after changing bundle/, plugins/, dialog-drag/,
# history-nav/ or session-nav/.
set -eu
# Run as `npm run build`'s prebuild, npm passes a user .npmrc allow-scripts on
# as npm_config_allow_scripts, which npm 11 rejects in the nested install below
# (EALLOWSCRIPTS). setup.sh drops it for the same reason.
unset npm_config_allow_scripts
cd "$(dirname "$0")/.."
cd runtime
# npm treats an unchanged version as up to date; drop the copies to refresh them.
rm -rf node_modules/dsh-linux-bundle node_modules/dsh-linux-plugins node_modules/dsh-history-nav node_modules/dsh-session-nav node_modules/dsh-dialog-drag
npm install --install-links --ignore-scripts --no-audit --no-fund --loglevel=error
cd ..
node bundle/scripts/gen-presets.mjs runtime bundle/generated/presets.patch.yml
# npm copied the bundle before generation; keep its runtime preset copy in sync.
cp bundle/generated/presets.patch.yml runtime/node_modules/dsh-linux-bundle/generated/presets.patch.yml
node scripts/patch-account-launcher.mjs runtime
node scripts/patch-session-title.mjs runtime
node scripts/patch-workspace-activity-order.mjs runtime
node scripts/patch-session-workspace-move.mjs runtime
node scripts/patch-workspace-folded-pending.mjs runtime
node scripts/patch-model-failover.mjs runtime
node scripts/patch-provider-error-classification.mjs runtime
node scripts/patch-settings-expressions.mjs runtime
node scripts/patch-openrouter-models.mjs runtime
node scripts/patch-worktree-base.mjs runtime
node scripts/patch-linux-shortcuts.mjs runtime
