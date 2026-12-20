# dsh-history-nav

Browser-style back/forward history navigation across sessions and global main
panels in DSH for Linux. Installed through `dsh-linux-bundle`, so no separate
plugin installation is needed.

| Keys | Moves |
| --- | --- |
| Alt+Left | back one visited location |
| Alt+Right | forward one visited location |
| Backspace (when focus is on the page body) | back one visited location |

A location is a session shown in the main view or a global main panel (such as
Plugins or Schedules), including the session behind that panel. Switching to a
new location after going back drops the old forward branch. History is kept in
memory for the page lifetime and is not persisted across reloads; right-sidebar
tabs, dialogs, in-session view tabs and scroll position are not tracked.

Navigation stops at either end without wrapping. Roles of editing targets
(`input`, `textarea`, `select` and contenteditable editors) and terminals win
over the keys: Backspace always edits there, and on Apple platforms Alt+Left and
Alt+Right keep Option+word movement in editable fields. On Linux and Windows
Alt+Left and Alt+Right also navigate from the composer, where Chromium has no
Alt+Arrow word binding. Dialogs, menus, list boxes and IME composition suppress
navigation. Focused controls, custom widgets, shadow-DOM targets and unknown
focused elements own Backspace; Alt+Arrow also yields to unknown focused
elements that match no known control.

The keys are handled by a plain `keydown` listener rather than DSH's shortcut
service, because Linux Web reserves `ArrowLeft`, `ArrowRight` and `Backspace`,
so they cannot be recorded in Settings. This matches `session-nav`.

Entries whose session is archived or missing and panels that no longer accept
selection are dropped on restore and skipped in the direction pressed. If a
lookup fails transiently, the entry is skipped for that keypress without being
dropped; repeated lookup failures drop it as unusable.

Package tests under `test/` cover the client behavior and upstream source
contracts; the upgrade pipeline runs those contract guards against each
candidate DSH release before shipping, which is why the `engines.dsh` range is
wider than one exact version. The real desktop end-to-end test is
`test/e2e/history-nav.test.mjs` at the repository root and runs through the
root `npm run test:e2e` suite.

Remove this package, its bundle dependency and row, its tests, and its README
paragraph when upstream DSH ships browser-style history navigation together
with editable Linux Web key bindings. The draft upstream request is in
[`docs/superpowers/upstream/history-navigation-request.md`](../docs/superpowers/upstream/history-navigation-request.md).
