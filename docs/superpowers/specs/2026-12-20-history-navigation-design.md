# Bundled history navigation

## Intent

Make Backspace and Alt+Left work as browser-style back navigation in DSH for Linux, with Alt+Right going forward, across sessions and global panels. Upstream DSH has no navigation history, and its Linux Web shortcut service reserves `ArrowLeft`, `ArrowRight` and `Backspace`, so the commands cannot be configured in Settings. Two community plugins exist, but neither is an admitted dependency: `dsh-client-ui-history-nav` declares `engines.dsh` below 0.3.0 and is older than the 60-day gate, while `dsh-nav-history` is a four-tool community bundle that leaves history shortcuts unbound on Linux Web by default. This repository therefore ships its own small first-party plugin, modeled on `session-nav`.

## Goals

- Track visited main-view locations: sessions and global main panels (`ctx.layout.panelInfo.activePanelId`), in visit order.
- `Alt+Left` goes back and `Alt+Right` goes forward; `Backspace` goes back only when focus is not in a text-editing target.
- Coalesce a navigation action that changes session and panel together into one history entry, and never record the intermediate states of a restore.
- Drop stale entries (archived or missing session, panel that refuses selection) without moving the cursor or leaving a dead entry.
- Ship through `dsh-linux-bundle` enabled for every installation, with unit tests, upstream-source contract tests, a composition test, and real Electron E2E coverage.
- Document keys and boundaries in the README, and keep an upstream Discussion request recording the gap and removal condition.

## Non-goals and anti-goals

- Do not add settings, localStorage persistence, a bottom history bar, mouse side buttons, message navigation, or editable shortcut bindings. DSH Settings cannot record these keys on Linux Web.
- Do not track right-sidebar tabs, dialogs, in-session view tabs, or scroll position.
- Do not patch upstream DSH, its shortcut service, or the shell page-keys script.
- Do not bundle a community plugin; a first-party package keeps the Linux-specific key handling and removal condition in one place.

## Constraints and coupling

The plugin reads the documented `sessions.list` snapshot (`retainedBy.mainView`) for the current session, `layout.panelInfo` for the active global panel, `layout.selectPanel` to restore panels, and `uiWorkspace.openSession` to restore sessions. `uiWorkspace.selection` is private and is not used.

Recording is driven by the `sessions.list` and `layout.panelInfo` observables. A session open from a panel changes both and clears the panel; recording is coalesced in a microtask so only the final location is pushed. Restore is synchronous and guarded by an `applying` flag; its own notifications must not append phantom entries, and a restore whose landing differs from the recorded entry rewrites that entry instead of changing the cursor.

The main upgrade risk is the upstream observable/service contract and the DOM/key contracts (composer focus, dialogs, menus, terminal). Both are guarded by source-contract tests and real Electron tests. Backspace must never fire while an input, textarea, select, contenteditable editor, or terminal owns focus; Alt+Left/Right must not override Option-word-movement in editable fields on Apple platforms. The plugin uses a plain `keydown` listener because the shortcut service rejects these keys on Linux Web, the same reason `session-nav` does.

## Approaches considered

1. **Configure or add a DSH shortcut binding.** Rejected: `bindingIssue` reserves arrows and Backspace on Linux Web, so Settings rejects them.
2. **Install a community plugin.** Rejected for bundling: `dsh-client-ui-history-nav` fails the DSH range and 60-day gate; `dsh-nav-history` is a multi-tool community bundle that is never bundled and leaves the Linux history chord unbound by default.
3. **First-party direct-key plugin modeled on `session-nav`.** Selected: small, dependency-free, bundled by default, testable against the pinned runtime, removable when upstream ships equivalent history navigation.

## Behavior

- Location is `{ panelId, sessionId }`. A location with both null is ignored. Consecutive duplicates are not pushed. Pushing after going back truncates the forward branch. At most 100 entries are kept.
- Page load starts the stack at the current location when one exists.
- `Alt+Left`/`Alt+Right` are accepted outside overlays, menus, and `.xterm`; on Apple platforms they are ignored inside editable targets, while on Linux/Windows they also work from the composer (where Chromium has no Alt+Arrow word binding).
- `Backspace` with no modifiers goes back only outside editable targets, `.xterm`, overlays, and menus.
- Composition, default-prevented events, and Ctrl/Meta/Shift chords are ignored. At either end, the key is not consumed.
- Restoring a session calls `uiWorkspace.openSession` when the session differs; restoring a panel calls `layout.selectPanel`, and returning to a conversation calls `selectPanel(null)` when a panel is active. A session missing from the catalog, archived, or a panel selection that throws removes that entry and continues to the next candidate in the direction pressed; if none remains the cursor stays put and the key is not consumed.
- History lives in memory only and is lost on reload.

## Verification

Run the plugin unit and contract tests with the pinned runtime, the bundle composition test, and the Electron E2E test covering session back/forward, panel round-trips, composer Backspace suppression, dialog suppression, boundaries, and forward-branch truncation. Then run the repository `npm test` required by `AGENTS.md`. The already-installed desktop app is not rebuilt by this change; verification uses the checkout under Xvfb.
