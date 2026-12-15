# Real Curated-Plugin Install Smoke Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove real Discover installation of official Notion and reviewed Agent Router works on the shipped package.

**Architecture:** Add a separate live-network Electron E2E test, gated by `DSH_LINUX_REAL_PLUGIN_INSTALL=1`, alongside the existing hermetic Discover test. Enable that gate only in release package verification and forward it through the Ubuntu container harness.

**Tech Stack:** Node test runner, Electron/CDP helpers, production plugin index, Ubuntu/Docker release verification.

**Spec:** `docs/superpowers/specs/2026-12-15-real-plugin-install-smoke-design.md`

## Global Constraints

- Do not change the existing hermetic Discover test.
- Do not configure credentials or call Notion APIs.
- Install only into the throwaway profile; never modify the developer profile or source checkout.
- Agent Router must use `https://github.com/gengwg/dsh-agent-router` at `17351ce7e629f3c44b6034c9a6a24adaa9ebad82`.
- Routine local `npm test` must not require npm/GitHub availability.

## Review Focus

- Wrong package substitution: assert official `@deepseek-ai/dsh-notion` and the reviewed Agent Router Git source/commit, covered in Task 1.
- Partial installation: assert profile dependency, package files, and available Installed state, covered in Task 1.
- Restart duplication: assert exactly one installed entry per plugin after restart, covered in Task 1.
- Removal persistence: assert both profile and package directory stay removed after restart, covered in Task 1.
- Network unexpectedly required locally: assert the new test skips without the explicit gate, covered in Tasks 1 and 2.

---

### Task 1: Live production-index install smoke

**Files:**
- Create: `test/e2e/plugin-install.test.mjs`
- Read: `test/support/plugin-market.mjs`, `test/support/cdp.mjs`, `test/support/dsh-env.mjs`

**Interfaces:**
- Consumes: existing `launchApp`, `makeHome`, `fakeZenity`, `dismissNotice`, and UI evaluation helpers.
- Produces: test `app: Discover really installs Notion and Agent Router, preserves them on restart, and removes them`, skipped unless `DSH_LINUX_REAL_PLUGIN_INSTALL=1`.

- [ ] **Step 1: Write the live smoke and its gate**

Use the production index URL in the test. Launch a clean profile with the experimental plugin-market bundle, install `@deepseek-ai/dsh-notion` and `dsh-agent-router` through their visible Discover actions, and assert:
- `@deepseek-ai/dsh-notion` appears in profile dependencies and `node_modules`.
- Agent Router appears once with the reviewed Git URL and full commit, not an unscoped npm package.
- Both show available/installed state without credentials.
- After app restart, each remains installed exactly once.
- After uninstall and another restart, both profile dependencies and package directories remain absent.

Skip unless `DSH_LINUX_REAL_PLUGIN_INSTALL=1`; bound app and installer waits using existing helpers. Include app output and visible text in failure diagnostics.

- [ ] **Step 2: Verify the default gate is hermetic**

Run: `node --test test/e2e/plugin-install.test.mjs`
Expected: one skipped test, zero network-dependent work, zero failures.

- [ ] **Step 3: Run the live smoke against production**

Run: `DSH_LINUX_REAL_PLUGIN_INSTALL=1 node --test --test-timeout=300000 test/e2e/plugin-install.test.mjs`
Expected: PASS. If a real defect appears, reproduce it and fix the smallest responsible production or test-harness issue rather than weakening assertions.

- [ ] **Step 4: Commit the live smoke**

```bash
git add test/e2e/plugin-install.test.mjs docs/superpowers/specs/2026-12-15-real-plugin-install-smoke-design.md docs/superpowers/plans/2026-12-15-real-plugin-install-smoke.md
git commit -m "Add real curated plugin install smoke"
```

### Task 2: Enable live smoke in release package verification

**Files:**
- Modify: `test/container/run-in-ubuntu.sh`
- Modify: `.github/workflows/release.yml`
- Modify: `pipeline/test/release-workflow.test.mjs`

**Interfaces:**
- Consumes: `DSH_LINUX_REAL_PLUGIN_INSTALL=1` from the release build environment.
- Produces: the Ubuntu harness includes `test/e2e/plugin-install.test.mjs` and forwards the gate; local runs without the variable still skip it.

- [ ] **Step 1: Add a failing release-harness assertion**

Extend the release workflow tests to require the package step to set `DSH_LINUX_REAL_PLUGIN_INSTALL: 1`, and the Ubuntu harness to forward that variable and include `test/e2e/plugin-install.test.mjs` in its Node test command.

- [ ] **Step 2: Verify the assertion fails before wiring**

Run: `node --test pipeline/test/release-workflow.test.mjs`
Expected: FAIL on the missing live-install gate/forwarding.

- [ ] **Step 3: Wire the release and container gate**

Set `DSH_LINUX_REAL_PLUGIN_INSTALL: 1` only on the workflow's **Build and verify the Debian package** step. Forward it into Docker and the unprivileged test command, and include the new test file in the installed-package test invocation.

- [ ] **Step 4: Verify focused and complete suites**

Run: `node --test pipeline/test/release-workflow.test.mjs`
Expected: PASS.

Run: `npm test`
Expected: all four stages pass; the live test skips locally.

Run: `npm run build && DSH_LINUX_REAL_PLUGIN_INSTALL=1 npm run test:ubuntu`
Expected: the live smoke and both Ubuntu 26.04/24.04 package suites pass with zero failures.

- [ ] **Step 5: Commit and review**

```bash
git add test/container/run-in-ubuntu.sh .github/workflows/release.yml pipeline/test/release-workflow.test.mjs
git commit -m "Run live plugin installs in package verification"
```

Review the final diff and logs, open one PR, wait for independent checks, and merge only when comments are resolved.
