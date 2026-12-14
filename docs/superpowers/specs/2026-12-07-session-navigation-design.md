# Bundled session navigation

## Intent

Make Alt+Up/Down session navigation and Alt+Shift+Up/Down workspace navigation work out of the box in DSH for Linux. The user expected `dsh-session-nav` to be bundled; it is currently an external add-on that is not shipped, offered, or tested by this repository.

## Goals

- Vendor `dsh-session-nav` 0.1.0 and its MIT notice as a small top-level package with no runtime dependencies.
- Install it through the existing `dsh-linux-bundle` dependency graph and insert its `session-nav` row in the default bundle, enabled for every installation.
- Preserve the plugin's existing behavior: sidebar order, official `uiWorkspace` actions, recency fallback, no wrapping, and no navigation from dialogs, menus, list popups, composition, or Ctrl/Meta chords.
- Run the plugin's unit tests in the repository suite and add real Electron/browser E2E coverage for session and workspace navigation, including composer focus and boundaries.
- Document the keys as built-in behavior rather than an optional external add-on.

## Non-goals and anti-goals

- Do not add the arrows to DSH's editable Settings shortcut catalog; upstream rejects these bindings on Linux Web.
- Do not modify upstream's shortcut service or redesign the other unbound Linux Web commands.
- Do not move session/workspace logic into `shell/src/page-keys.js` or duplicate `uiWorkspace` behavior there.
- Do not add wrap-around, new key bindings, runtime dependencies, or a second navigation implementation.
- Do not alter the currently installed profile as part of the repository change; delivery is through a rebuilt package.

## Constraints and coupling

The plugin uses the official `uiWorkspace` service but derives visual order from sidebar `data-row-key` attributes. That DOM contract is the main upgrade risk and must be exercised against the real pinned DSH UI. The running installation is DSH `0.2.2-rc.5`, matching the plugin's declared compatibility range.

`runtime/node_modules` is the shipped dependency tree. The development and upgrade refresh paths currently remove only `dsh-linux-bundle` and `dsh-linux-plugins` before npm installation; they must also remove `dsh-session-nav`, or same-version source changes can remain stale.

## Approaches considered

1. **Install the external plugin only in the active profile.** Immediate personal fix, but leaves the distribution behavior and test gap unchanged. Rejected for the selected goal.
2. **Add it to the curated optional catalog.** Improves discovery but still requires installation and does not provide the expected out-of-box behavior. Rejected.
3. **Vendor it into the default bundle.** Adds a small maintained source package and upgrade-test responsibility, but gives every installation the behavior and tests the DOM/API coupling with the pinned runtime. Selected.
4. **Fold the logic into the shell's injected key handler.** Rejected because it would bypass the plugin lifecycle and duplicate the official workspace-service integration.

## Implementation outline

- Add `session-nav/` containing the vendored `package.json`, host/client modules, license/provenance notes, and unit tests.
- Add `dsh-session-nav` as a `file:../session-nav` dependency of `dsh-linux-bundle` and of the runtime, following the existing `dsh-linux-plugins` convention because npm does not install transitive local-file dependencies here; insert `session-nav` in `bundle/cordis.patch.yml`.
- Include the package tests in the root test command and refresh the new package in `scripts/dev-install.sh` and `pipeline/upgrade.mjs`.
- Regenerate `runtime/package-lock.json` through the existing install path.
- Update the README's desktop-key documentation and remove `dsh-session-nav` from the external add-on list.
- Add E2E assertions using actual sidebar session/workspace order. Verify previous/next, no wrapping at either end, Alt+Shift workspace movement, operation while the composer is focused, and suppression inside a dialog.

## Verification

Run the focused session-nav unit and E2E tests first, then the full `npm test` required by the repository. Inspect the composed profile for the active `session-nav` row. Verify through the real Electron app rather than a DOM mock alone. A source checkout change does not update the already-installed GUI; any installed-package verification requires a new package build and installation, which is outside this change unless separately requested.
