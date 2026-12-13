# Sidebar Account Launcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a quiet username-first account launcher with a useful unavailable-profile fallback.

**Architecture:** Patch the existing upstream account component in both its
published source and browser bundle. Run one idempotent patch after runtime
installs and upgrades; never replace the settings slot or account operations.

**Tech Stack:** TypeScript/React source, CSS modules, Node.js built-in test
runner, the existing shell and upgrade scripts.

**Spec:** `docs/superpowers/specs/2026-12-12-sidebar-account-launcher-design.md`

## Global Constraints

- No new dependencies.
- Preserve profile name/contact priority and every authentication operation.
- Keep the patch idempotent; changed upstream anchors must fail loudly.
- Do not commit or push.

## Review Focus

- A ready profile with a name still wins over contact and fallback copy.
- A missing or failed profile reads `DeepSeek account`, not a signed-in status.
- A loading profile stays blank; collapsed and signed-out rows do not gain a
  chevron or provider heading.
- Long identities truncate instead of widening the sidebar.
- Reinstalling or upgrading neither double-applies nor silently skips the patch.

## Causal Map

`scripts/dev-install.sh` / `pipeline/upgrade.mjs` -> runtime patch -> upstream
source + browser bundle -> served account launcher. Account stream -> existing
`AccountMenu` label selection -> name/contact/fallback. CSS module -> row
geometry and truncation. Menu item metadata -> provider heading and existing
settings/contact/sign-out actions. No path writes credentials or account state.

---

### Task 1: Runtime patch with focused tests

**Files:**
- Create: `scripts/patch-account-launcher.mjs`
- Create: `pipeline/test/account-launcher-patch.test.mjs`

**Interfaces:**
- Produces: `patchAccountLauncher(runtimeRoot: string): void`, plus a CLI that
  accepts the runtime root as its first argument.
- Consumes: the installed
  `node_modules/@deepseek-ai/dsh-client-ui-settings-account` package.

- [ ] **Step 1: Write the failing patch test**

Copy the three source files, browser bundle, and locale declarations from the
real package into a unique temporary runtime. Assert the patched source keeps
`profile.value.name ?? profile.value.contact ?? t('signedIn')`, adds a
signed-in-only chevron and provider heading, uses localized account fallback
copy, removes the signed-in inset, uses a 36px row, and makes the label flexible.
Assert the browser bundle carries equivalent markup and styles. Run the patch
twice and require identical output. Replace one required anchor and require a
throwing control.

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test pipeline/test/account-launcher-patch.test.mjs`
Expected: FAIL because `scripts/patch-account-launcher.mjs` does not exist.

- [ ] **Step 3: Implement the minimal patch utility**

Apply exact, single-match source and bundle replacements. Detect the two
published primitive import layouts and CSS-module prefix from the bundle. Treat
an already-new anchor as idempotent success; if neither old nor new anchor is
present, throw with the file and patch name. Update all eight locale values and
the generated locale declarations. Do not edit source maps.

- [ ] **Step 4: Run the focused test**

Run: `node --test pipeline/test/account-launcher-patch.test.mjs`
Expected: PASS, including the idempotency and changed-anchor control.

### Task 2: Install and upgrade integration

**Files:**
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs`
- Test: `pipeline/test/account-launcher-patch.test.mjs`

**Interfaces:**
- Consumes: `patchAccountLauncher(runtimeRoot)` from Task 1.

- [ ] **Step 1: Add failing integration assertions**

Assert both install paths invoke the patch after their npm install, with the
upgrade patch after registry signature verification.

- [ ] **Step 2: Run the focused test to verify the new assertions fail**

Run: `node --test pipeline/test/account-launcher-patch.test.mjs`
Expected: FAIL on the missing install/upgrade calls.

- [ ] **Step 3: Wire the patch into both paths**

Call `node scripts/patch-account-launcher.mjs runtime` at the end of
`scripts/dev-install.sh`. Invoke the script with the scratch runtime at the end
of the upgrade's `regenerate presets from upstream` check. Keep registry
signature verification on the untouched npm artifacts.

- [ ] **Step 4: Run focused verification and apply to the checkout**

Run: `node --test pipeline/test/account-launcher-patch.test.mjs`
Expected: PASS.
Run: `node scripts/patch-account-launcher.mjs runtime`
Expected: the checkout source and browser bundle contain the launcher change.

### Task 3: Whole-system verification and review

**Files:**
- Review only: all files above and the installed account package.

- [ ] **Step 1: Run the repository suite**

Run: `npm test`
Expected: all unit and end-to-end tests pass; report any environment-skipped
checks exactly.

- [ ] **Step 2: Apply the rebuilt client to the running installation**

Use the same patch utility against
`/opt/dsh-linux/resources/runtime`, then verify the patched package and the
existing GUI URL serve the new account bundle. Do not start a replacement GUI.

- [ ] **Step 3: Review the final diff and UX**

Inspect the complete tracked diff, confirm no user file is touched, and request
one fresh UI/UX review covering name/contact/fallback, collapsed and signed-out
states, menu behavior, and visual consistency. Report any visual verification
the connected environment cannot provide.
