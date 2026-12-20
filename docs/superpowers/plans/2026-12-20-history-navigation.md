# History Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship browser-style back/forward history navigation across sessions and global main panels in DSH for Linux, with `Alt+Left`/`Alt+Right` and non-editing `Backspace`, as a bundled first-party plugin.

**Architecture:** Add a dependency-free `history-nav/` package whose browser half follows `session-nav`: a plain `keydown` listener plus subscriptions to `ctx.sessions.list` and `ctx.layout.panelInfo`. Recording is coalesced in a microtask and suppressed during restore; `uiWorkspace.openSession` and `layout.selectPanel` restore pages. The package is wired into `dsh-linux-bundle` and `runtime` like `session-nav`.

**Tech Stack:** Plain ESM JavaScript for the DSH web module-loader (`window.__ModuleLoader__`), Node `node:test` for unit/contract tests, Electron CDP tests for the real app, `dsh --dump-config` for bundle composition.

**Spec:** `docs/superpowers/specs/2026-12-20-history-navigation-design.md`

## Global Constraints

- No new runtime dependencies; MIT license; package name `dsh-history-nav`; row id `history-nav`.
- Do not commit, push, or open a PR until the user asks; implement in the worktree only.
- `npm test` is the repository check, run only after `scripts/setup.sh` in a fresh worktree.
- Linux Web shortcut service reserves `ArrowLeft`, `ArrowRight`, `Backspace`; do not attempt to register this as a DSH Settings shortcut.
- Backspace must never consume input in an input, textarea, select, contenteditable, or `.xterm`; respect dialogs/menus/composition.
- Keep the plugin small and removable: one host no-op module, one client module, no persistence, no UI chrome.

## Review Focus

- A user presses Alt+Left while the composer still has focus right after sending: navigation must work on Linux, but Option+Left word movement must remain intact on Apple platforms.
- A user presses Backspace in the composer or terminal: it must edit text / reach the terminal, never navigate.
- A session open from a global panel changes session and clears the panel in one action: only the final location is recorded, never a phantom panel+new-session entry.
- The target of Back/Forward was archived or its panel was unloaded: the action drops that entry and does not land on a wrong page or leave a dead entry.
- A dialog or menu is open but focus sits on a trigger or button: shortcuts are inert; after closing, navigation works again.

---

### Task 1: Create the `history-nav` package and tests

**Files:**
- Create: `history-nav/package.json`
- Create: `history-nav/index.js`
- Create: `history-nav/client.js`
- Create: `history-nav/cordis.patch.yml`
- Create: `history-nav/LICENSE`
- Create: `history-nav/README.md`
- Create: `history-nav/test/harness.mjs`
- Create: `history-nav/test/nav.test.mjs`
- Create: `history-nav/test/upstream.test.mjs`

**Interfaces:**
- Consumes: `ctx.sessions.list` observable (`getSnapshot`, `subscribe`), `ctx.workspaces.list` snapshot (`archivedSessionIds`), `ctx.uiWorkspace.openSession(id)`, `ctx.layout.panelInfo` observable, `ctx.layout.selectPanel(id | null)`.
- Produces: package `dsh-history-nav` with host export `{ name: 'dsh-history-nav', apply }` and browser export `{ name: 'dsh-history-nav', inject: ['sessions', 'workspaces', 'uiWorkspace', 'layout'], apply }`; row id `history-nav`.

- [ ] **Step 1: Write the failing unit tests**

Create `history-nav/test/harness.mjs` modeled on `session-nav/test/harness.mjs`: load `client.js` through a fake `window.__ModuleLoader__`, provide fake `sessions.list`/`workspaces.list` observables with `subscribe`, fake `layout.panelInfo`/`selectPanel`, fake `uiWorkspace.openSession`, fake `window` key listeners, and `navigator.platform`. Expose `setLocation({ sessionId, panelId })`, `press(key, options)`, `flush()` (await one microtask), `opened`, `panelCalls`, `dispose()`. Fake `openSession` sets `panelId` to `null` and the session, notifying both observables like DSH; `selectPanel` updates panel info and throws for unregistered panel ids.

Write `history-nav/test/nav.test.mjs` with tests named:
- `Alt+Left and Alt+Right walk session history and update the focused session`
- `opening a session from a panel records one conversation entry, not the intermediate panel state`
- `panel and session entries round-trip through selectPanel and openSession`
- `Backspace goes back outside text fields but edits inside them`
- `Alt+Arrows work from the composer on Linux and yield to word movement on Apple platforms`
- `dialogs, menus, and terminals suppress navigation`
- `consecutive duplicates collapse and new navigation truncates the forward branch`
- `missing, archived, or unregistered targets are dropped and skipped in the pressed direction`
- `navigation stops at both ends without preventing the default key action`

Create `history-nav/test/upstream.test.mjs` checking the pinned runtime source contracts: `dsh-client-ui-workspace/src/client/navigation.ts` has `openSession(target` and calls `selectPanel(null)`; `dsh-client-ui-layout/src/client/service.ts` exposes `panelInfo` and `selectPanel`; `dsh-api-session-controller/src/client/contract/sessions.ts` keeps `readonly list: ObservableSnapshot<SessionListState>`; `dsh-client-shortcuts/src/configuration.ts` still reserves `ArrowLeft`, `ArrowRight` and `Backspace` (with a comment to switch to `ctx.shortcuts` if upstream allows them).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test history-nav/test/*.test.mjs`
Expected: FAIL because `history-nav/client.js` and the package do not exist.

- [ ] **Step 3: Implement the package**

Add `history-nav/package.json` copying the `session-nav` manifest shape: `name: dsh-history-nav`, `version: 0.1.0`, MIT, `type: module`, `main/index/exports/files`, `scripts.test` running the unit tests with `DSH_NODE_MODULES` default `../runtime/node_modules`, `engines` `node >=22.18`, `dsh >=0.3.0-rc.4 <0.4.0-0`, `dsh.bundle.patch: ./cordis.patch.yml`, `dsh.client` platform `web` injecting `@deepseek-ai/dsh-api-session-controller`, `@deepseek-ai/dsh-api-workspace-controller`, `@deepseek-ai/dsh-client-ui-workspace`, `@deepseek-ai/dsh-client-ui-layout`.

Add `history-nav/index.js` with a no-op `apply()` like `session-nav`.

Implement `history-nav/client.js`:
- Constants: `OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-menu-popup], [role="listbox"]'`, `EDITING = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], .xterm'`, `MAX_ENTRIES = 100`.
- `readLocation`: panel id from `ctx.layout.panelInfo.getSnapshot().activePanelId`, session id from the session in `ctx.sessions.list.getSnapshot().byId` with `(retainedBy?.mainView ?? 0) > 0`. Normalize null/undefined to `null`.
- `entryKey({ panelId, sessionId })` = `${panelId ?? ''}|${sessionId ?? ''}`.
- State `entries`, `index`, `applying`, `pending`.
- `record()`: ignore when `applying` or location empty; return when same as `entries[index]`; truncate `entries` to `index + 1`, push location, cap at `MAX_ENTRIES` by shifting and keeping index at last.
- `scheduleRecord()`: set `pending` and `queueMicrotask`; the microtask clears pending, re-reads current location and records it.
- `applyEntry(entry)`: validate session exists in `sessions.list.byId` and is not in `workspaces.list.archivedSessionIds`; set `applying = true`; if session differs call `uiWorkspace.openSession(entry.sessionId)`; if `entry.panelId !== null` call `layout.selectPanel(entry.panelId)` when the active panel differs; else call `layout.selectPanel(null)` when a panel is active; catch errors, warn, return false; finally clear `applying`. On success, if the actual landing key differs from the entry key, rewrite the entry at its current position (passed by caller) to the landing.
- `step(direction)`: loop over candidate index `target = index + direction`; for invalid/refused entries splice them out and adjust `index`/`target` so the cursor stays on the current entry and the loop continues in the same direction; on success set `index = target` and rewrite if needed; return true; return false when no candidate succeeds.
- Key handler: ignore `defaultPrevented`, `isComposing`, deprecated `keyCode === 229`; ignore if target/active element is inside `OVERLAY` or `.xterm`; ignore when `document.querySelector('[role="menu"], [data-menu-popup]')`. For `ArrowLeft`/`ArrowRight` require `altKey && !ctrlKey && !metaKey && !shiftKey`; if Apple platform (`/Mac|iPod|iPhone|iPad/.test(navigator.platform)`) and target closest `EDITING`, ignore. For `Backspace` require no alt/ctrl/meta/shift and target not closest `EDITING`. Call `step(-1)`/`step(+1)`; `preventDefault()` only when it returns true. Do not wrap.
- `apply(ctx)`: initial `scheduleRecord()` then subscribe both observables to `scheduleRecord`; attach keydown listener; dispose both subscriptions and the listener in `ctx.effect`.

Add `history-nav/cordis.patch.yml` with `- insert: - id: history-nav name: dsh-history-nav`, LICENSE (MIT, gengwg), and a short README documenting keys, boundaries (in-memory, main view only), the reason these keys cannot live in Settings, and the upstream removal condition.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test history-nav/test/*.test.mjs`
Expected: PASS for both test files.

### Task 2: Wire the package into the default bundle and runtime

**Files:**
- Modify: `bundle/cordis.patch.yml` (insert row after `session-nav`)
- Modify: `bundle/package.json`
- Modify: `runtime/package.json`
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs`
- Modify: `pipeline/test/account-launcher-patch.test.mjs`
- Modify: `package.json`
- Create: `bundle/test/history-nav.test.js`
- Regenerate: `runtime/package-lock.json`

**Interfaces:**
- Consumes: Task 1's `dsh-history-nav` package and row id `history-nav`.
- Produces: `history-nav` row in the composed default profile; `runtime/node_modules/dsh-history-nav` refreshed by `scripts/dev-install.sh`; upgrade refresh removes stale copies and runs history-nav contract tests against candidates; root `npm run test:unit` includes the package tests.

- [ ] **Step 1: Write the failing composition test**

Create `bundle/test/history-nav.test.js` mirroring `bundle/test/session-nav.test.js`: `makeHome({ bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle'] })`, run `runDsh(h, ['--dump-config'])`, assert exit 0 and output matches `/^- id: history-nav\n  name: dsh-history-nav$/m`.

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test bundle/test/history-nav.test.js`
Expected: FAIL because the composed profile has no `history-nav` row.

- [ ] **Step 3: Add wiring**

Add `"dsh-history-nav": "file:../history-nav"` to `bundle/package.json` and `runtime/package.json`. Insert the `history-nav` row and a two-line comment in the first `insert` block of `bundle/cordis.patch.yml` next to `session-nav`. Add `node_modules/dsh-history-nav` to the `rm -rf` list in `scripts/dev-install.sh` and update its header comment to mention `history-nav/`. Add `'dsh-history-nav'` to the runtime copy-removal list and a `history navigation tests against the candidate` check in `pipeline/upgrade.mjs` running `history-nav/test/nav.test.mjs` and `history-nav/test/upstream.test.mjs` with TAP pass/skip checks, matching the session-nav check. Update the expected `rm -rf` line in `pipeline/test/account-launcher-patch.test.mjs`. Add `DSH_NODE_MODULES="$PWD/runtime/node_modules" npm --prefix history-nav test` next to the session-nav command in root `package.json` `test:unit`.

Run `./scripts/dev-install.sh` to install the new file dependency and regenerate the lockfile. Verify `diff -q history-nav/client.js runtime/node_modules/dsh-history-nav/client.js` is silent.

- [ ] **Step 4: Run the composition and unit tests**

Run: `node --test bundle/test/history-nav.test.js bundle/test/session-nav.test.js`
Run: `DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test history-nav/test/*.test.mjs`
Expected: PASS.

### Task 3: Add real Electron E2E coverage

**Files:**
- Create: `test/e2e/history-nav.test.mjs`

**Interfaces:**
- Consumes: `launchApp`, `MODIFIERS`, `makeHome`, `mockProviderPatch`, `startMockLlm`, `fakeZenity`, `openWorkspace`, `sendMessage`, `clickExpr`, `UI`.
- Produces: a real desktop test proving the plugin is mounted and works end to end.

- [ ] **Step 1: Write the failing E2E test**

Create `test/e2e/history-nav.test.mjs` following `app-workflows.test.mjs`: launch the app with a mock provider, open the workspace, send `first nav message` (reply `NAV-FIRST-REPLY`), press Ctrl+N and send `second nav message` (reply `NAV-SECOND-REPLY`). With focus still in the composer, press `Alt+ArrowLeft` and wait for the first conversation; press `Alt+ArrowRight` and wait for the second. Blur focus (`document.activeElement.blur()`) and press `Backspace`, expecting the first conversation; focus the composer, type `j`, press `Backspace`, and assert the draft clears without changing the conversation. Open the Plugins panel via `clickExpr('Plugins')`, wait for the panel, press `Alt+ArrowLeft` to return to the conversation, then `Alt+ArrowRight` to return to the panel. Open Settings with Ctrl+, assert focus is inside the dialog, press `Alt+ArrowLeft`, and assert the session/panel did not change; close with Escape. Navigate back to the first conversation, press `Alt+ArrowLeft` again and assert no wrap/navigation, then press `Alt+ArrowRight` after navigating to the second session to verify forward direction. Include a forward-branch truncation check: after going back to the first session, press Ctrl+N and assert `Alt+ArrowRight` no longer reaches the old second session.

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test --test-concurrency=1 --test-timeout=300000 --test-name-pattern='history navigation' test/e2e/history-nav.test.mjs`
Expected: FAIL at the first back navigation (or earlier if the test selector needs adjusting); inspect output rather than guessing.

- [ ] **Step 3: Adjust only test selectors or waits if the real app differs**

Keep assertions on real conversation content and `[data-global-panel]`; never add production hooks solely for tests.

- [ ] **Step 4: Run it to verify it passes**

Run: `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/history-nav.test.mjs`
Expected: PASS.

### Task 4: Documentation and upstream request

**Files:**
- Modify: `README.md` (built-in keys paragraph and curated/plugin notes if needed)
- Create: `docs/superpowers/upstream/history-navigation-request.md`

**Interfaces:**
- Produces: documented built-in keys, boundaries, removal condition, and a ready-to-post upstream Discussion draft.

- [ ] **Step 1: Update README**

In the **Desktop keys** paragraph, state that `Alt+←`/`Alt+→` go back/forward across visited sessions and global panels, Backspace goes back only outside text fields and terminals, the keys are not editable in Settings because Linux Web reserves them, and history is per page load. Note the plugin is removed when upstream ships equivalent history navigation.

- [ ] **Step 2: Write upstream Discussion draft**

Create `docs/superpowers/upstream/history-navigation-request.md` in the style of the existing request drafts: destination `https://github.com/deepseek-ai/deepseek-harness/discussions`, status draft, title, motivation (no URL routing/history; Linux Web reserves keys; two community plugins exist), requested behavior (visited locations across sessions and global panels, back/forward actions with Alt+Left/Right on Windows/Linux and Cmd+[/] on macOS, Backspace outside editors, rebindable through the shortcut service once Linux allows arrows), and local workaround/removal condition.

### Task 5: Verification

- [ ] **Step 1: Run focused tests**

Run: `node --test bundle/test/history-nav.test.js bundle/test/session-nav.test.js`
Run: `DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test history-nav/test/*.test.mjs`
Run: `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/history-nav.test.mjs`
Run: `node --test pipeline/test/account-launcher-patch.test.mjs`

- [ ] **Step 2: Run the full repository test suite**

Run: `npm test`
Expected: PASS; if any test fails, determine whether it fails on unmodified `origin/main` before blaming this change. Report exact totals and skips; do not claim success from a partial run.

- [ ] **Step 3: Review the final diff**

Run: `git status --short` and `git diff --stat`; confirm no unrelated files changed and no commit or push was created.
