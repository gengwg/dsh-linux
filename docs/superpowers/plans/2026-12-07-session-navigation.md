# Bundled Session Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Alt+Up/Down session navigation and Alt+Shift+Up/Down workspace navigation as default, tested DSH for Linux behavior.

**Architecture:** Vendor the dependency-free `dsh-session-nav` package and mount its existing host row through `dsh-linux-bundle`. Keep its browser listener and official `uiWorkspace` integration intact; the existing runtime dependency-copy path ships it with the pinned DSH installation.

**Tech Stack:** JavaScript ES modules, Node `node:test`, Cordis patch YAML, npm file dependencies, Electron/CDP end-to-end tests.

**Spec:** `docs/superpowers/specs/2026-12-07-session-navigation-design.md`

## Global Constraints

- Vendor `dsh-session-nav` 0.1.0 from upstream commit `0d909296a2f1ca1652aca70d004c7585ea37bf98`, preserving its MIT notice and behavior.
- No runtime dependencies, wrap-around, new bindings, upstream shortcut-service changes, or second implementation in `shell/src/page-keys.js`.
- The arrows remain absent from Settings because Linux Web rejects them.
- Do not modify the active profile or the installed GUI; this is a repository/package change.
- Do not commit or push unless the user separately asks.

## Review Focus

- **Sidebar order versus recency:** visible sidebar order must win, including manually ordered/grouped rows; `nav.test.mjs` pins this and Task 2 exercises it in the real UI.
- **Blank, subagent, and side sessions:** fallback navigation must skip them; the vendored recency tests in Task 1 pin each case.
- **Collapsed, empty, and Ungrouped workspaces:** open a real workspace only when appropriate and never open Ungrouped; Task 1's workspace unit tests pin these branches.
- **Dialogs, menus, composition, and modified chords:** do not navigate away from the user's current context; Task 1 pins the input guards and Task 2 checks a real Settings dialog.
- **Stale shipped copy:** a same-version source edit must not leave an old package in `runtime/node_modules`; Task 2 deliberately dirties the generated copy and proves the development refresh replaces it. The equivalent pipeline edit receives final review.
- **Upstream contract drift:** sidebar row keys, `uiWorkspace`, session fields, and arrow-key reservation must be checked against the pinned runtime; Task 1 runs `upstream.test.mjs` with `DSH_NODE_MODULES` set.

---

### Task 1: Vendor the standalone package and its behavioral tests

**Files:**
- Create: `session-nav/package.json`
- Create: `session-nav/index.js`
- Create: `session-nav/client.js`
- Create: `session-nav/cordis.patch.yml`
- Create: `session-nav/LICENSE`
- Create: `session-nav/README.md`
- Create: `session-nav/test/harness.mjs`
- Create: `session-nav/test/nav.test.mjs`
- Create: `session-nav/test/upstream.test.mjs`

**Interfaces:**
- Consumes: DSH client services `sessions.list` and `uiWorkspace`, plus sidebar `data-row-key` values.
- Produces: package `dsh-session-nav` with host export `apply()`, browser export `{ name: 'dsh-session-nav', inject: ['sessions', 'uiWorkspace'], apply }`, and row id `session-nav` for Task 2.

- [ ] **Step 1: Add the vendored test harness and behavioral tests first**

Copy `test/harness.mjs`, `test/nav.test.mjs`, and `test/upstream.test.mjs` from the pinned upstream commit. Do not copy `discovery.test.mjs`; Task 2's default-bundle Electron test replaces its separately installed-plugin discovery check.

- [ ] **Step 2: Prove the standalone tests fail before the implementation exists**

Run: `node --test session-nav/test/nav.test.mjs`
Expected: FAIL because `session-nav/client.js` does not exist.

- [ ] **Step 3: Vendor the package implementation and provenance**

Copy `package.json`, `index.js`, `client.js`, `cordis.patch.yml`, and `LICENSE` from the pinned commit. In `session-nav/README.md`, record the upstream repository, version `0.1.0`, commit `0d909296a2f1ca1652aca70d004c7585ea37bf98`, the default-bundle integration, and the exact key behavior. Keep `files` limited to the runtime modules, patch metadata, license, and provenance; no dependencies or build step.

- [ ] **Step 4: Run behavioral and pinned-upstream contract tests**

Run: `DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test session-nav/test/*.test.mjs`
Expected: all navigation, disposal, fallback, and upstream-contract tests PASS; none are skipped.

### Task 2: Mount by default and prove real navigation

**Files:**
- Create: `bundle/test/session-nav.test.js`
- Modify: `bundle/package.json`
- Modify: `bundle/cordis.patch.yml`
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs:157-162`
- Modify: `package.json`
- Modify: `runtime/package.json`
- Modify: `runtime/package-lock.json`
- Modify: `test/e2e/app.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 1's `dsh-session-nav` package and `session-nav` row id.
- Produces: default bundle dependency `dsh-session-nav: file:../session-nav`, an active `session-nav` row, refreshed runtime copies/lockfile, and real Alt-arrow navigation.

- [ ] **Step 1: Write the failing composed-profile test**

Create `bundle/test/session-nav.test.js` using `makeHome({ bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-linux-bundle'] })` and `runDsh(h, ['--dump-config'])`. Assert a successful dump and an output row `- id: session-nav` followed by `name: dsh-session-nav`. This tests DSH's actual composition output, not YAML source text.

Run: `node --test bundle/test/session-nav.test.js`
Expected: FAIL because the composed profile has no `session-nav` row.

- [ ] **Step 2: Write the failing real-application navigation test**

Add `app: Alt arrows navigate sessions and workspaces in sidebar order` to `test/e2e/app.test.mjs`, using the existing `makeHome`, mock LLM, `launchApp`, and CDP helpers. Give two project directories distinguishable replies and make fake Zenity select the first directory initially and the second when Ctrl+O adds a workspace.

The test must:
1. Create two sessions with unique replies in the first workspace and focus the composer.
2. Send Alt+Down (`modifiers: 1`, `code/key: ArrowDown`, keyCode 40) and assert the older session's reply appears; send Alt+Up (keyCode 38) and assert the newer session returns.
3. Assert Alt+Up at the first session and Alt+Down at the last session do not change the visible conversation.
4. Add the second workspace, create a session with a third unique reply, then use Alt+Shift+Up/Down to move between the first session shown in each workspace, asserting the expected reply each time.
5. Open Settings with Ctrl+Comma, send Alt+Shift+Up with focus inside the dialog, close Settings, and assert the original workspace/session remains current.

Run: `node --test --test-concurrency=1 --test-name-pattern='Alt arrows navigate' test/e2e/app.test.mjs`
Expected: FAIL at the first navigation assertion because no `session-nav` client is mounted.

- [ ] **Step 3: Wire the package into the default bundle**

Add the exact file dependency to `bundle/package.json` and, following the existing `dsh-linux-plugins` convention, directly to `runtime/package.json` because npm does not install the bundle's transitive local-file dependencies here. Insert the `session-nav`/`dsh-session-nav` row in the existing first `insert` block of `bundle/cordis.patch.yml`, with a short comment explaining the four arrow chords. Add the third package path to both refresh commands. Add the environment-qualified package test invocation to root `test` and `test:unit`.

- [ ] **Step 4: Refresh the composed runtime through the existing install path**

Run: `./scripts/dev-install.sh`
Expected: presets regenerate, npm installs the new file dependency, and `runtime/package-lock.json` contains `dsh-session-nav` linked to `../session-nav`. Confirm `runtime/node_modules/dsh-session-nav/client.js` matches `session-nav/client.js` with `diff -q`.

Append a stale-copy marker only to the generated `runtime/node_modules/dsh-session-nav/client.js`, rerun `./scripts/dev-install.sh`, and repeat `diff -q`. Expected: the marker disappears, proving same-version source refreshes replace the shipped development copy.

- [ ] **Step 5: Run the focused composition, unit, and real-application tests**

Run: `node --test bundle/test/session-nav.test.js`
Expected: PASS.

Run: `DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test session-nav/test/*.test.mjs`
Expected: all tests PASS, none skipped.

Run: `node --test --test-concurrency=1 --test-name-pattern='Alt arrows navigate' test/e2e/app.test.mjs`
Expected: the new Electron test PASSes all session, workspace, boundary, composer, and dialog assertions.

- [ ] **Step 6: Update user-facing documentation**

Move the four chords into the README's built-in Desktop keys paragraph, explain sidebar order and no wrapping briefly, and remove `dsh-session-nav` from Optional add-ons. Keep the note that these arrows cannot be edited in Settings.

### Task 3: Verify the complete repository change

**Files:**
- Review all Task 1-2 changes; no new implementation files.

**Interfaces:**
- Consumes: the completed default-bundle integration.
- Produces: inspected diff and full test evidence suitable for a later user-requested PR.

- [ ] **Step 1: Inspect the final diff and generated dependency changes**

Run: `git status --short && git diff --check && git diff --stat`
Expected: only the design/plan, vendored package, bundle wiring, refresh/test scripts, lockfile, E2E test, and README changed; no whitespace errors or unrelated files. Inspect the full diff, including license/provenance and lockfile links.

- [ ] **Step 2: Run the complete required test suite**

Run: `npm test`
Expected: PASS with the new session-nav tests and E2E test included. Report totals and any pre-existing skips; do not claim success from a partial run.

- [ ] **Step 3: Perform an independent final review**

Give a fresh reviewer the spec, full diff, user goal, and running-UI evidence. Ask specifically about sidebar-order assumptions, modal/input handling, package refresh correctness, lockfile consistency, whether the E2E assertions can produce false positives, and the discoverability/main flow of the built-in keys. Resolve substantiated findings and rerun the affected tests plus `npm test` if code changes result.
