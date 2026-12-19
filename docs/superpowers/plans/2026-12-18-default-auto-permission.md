# Default Auto Permission Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Start fresh DSH Linux root sessions in Auto review without changing existing-session or delegated-child policy.

**Architecture:** Mount the upstream Auto integration and a Linux host plugin in the existing bundle. The plugin uses the public `agent/created` lifecycle and `permissionPresets.set()` API, after upstream permission initialization. Existing mock-model scenarios opt out through the normal profile patch so unrelated tests do not gain reviewer calls.

**Tech Stack:** JavaScript ESM, Cordis plugins, YAML patches, Node test, existing Electron/CDP and mock-LLM fixtures.

**Spec:** `docs/superpowers/specs/2026-12-18-default-auto-permission-design.md`

## Global Constraints

- No new dependencies and no upstream package edits.
- Only unseeded `startup` root agents default to Auto; seeded forks/side/rewind sessions, `resume`, `clear`, `compact`, and subagents do not.
- Explicit headless permission flags still apply after creation and therefore win.
- Leave the upstream General-settings default selector unchanged.
- Run `scripts/setup.sh` before `npm test`; never push directly to `main`.

## Review Focus

- Fresh root creation records Auto before the first model turn; covered by the unit and desktop E2E tests.
- Resume/clear/compact and subagent creation perform no selection; covered by parameterized unit tests.
- Seeded root/side/rewind creation performs no selection; covered by parameterized unit tests and the real fork E2E.
- Auto registration precedes the Linux creation hook; covered by bundle-order assertions and the desktop E2E test.
- Unrelated mock scenarios keep deterministic Workspace Write behavior; covered by the default opt-out in `mockProviderPatch` and the full suite.
- A user can still switch the live session later; covered by asserting the plugin registers no permission-selection listener or setter beyond creation.

---

### Task 1: Auto-by-default plugin and real application coverage

**Files:**
- Create: `plugins/src/default-auto.js`
- Create: `plugins/test/default-auto.test.js`
- Create: `test/e2e/default-auto.test.mjs`
- Modify: `plugins/package.json`
- Modify: `bundle/cordis.patch.yml`
- Create: `bundle/test/default-auto.test.js`
- Modify: `test/support/dsh-env.mjs`
- Modify: `README.md` with Auto's full-host security boundary and Workspace Write alternative.
- Include: the approved design and this plan under `docs/superpowers/`.

**Interfaces:**
- Export `name = 'dsh-linux-default-auto'`, `inject = ['permissionPresets']`, and `apply(ctx)` from `plugins/src/default-auto.js`.
- On `agent/created`, call `ctx.permissionPresets.set(agent.session, 'auto')` only for a non-subagent `startup` agent.
- Extend `mockProviderPatch(baseURL, { defaultAuto = false } = {})`; false disables `dsh-linux-default-auto`, true leaves it enabled.

- [x] **Step 1: Write failing unit and bundle tests.** Verify the exact export contract, one fresh-root Auto selection, no writes for other sources or subagents, and no other event registration. Parse the bundle and assert ordered `auto-review` then `dsh-linux-default-auto` rows with the required package names.
- [x] **Step 2: Write the failing desktop E2E test.** Open a real workspace with `defaultAuto: true`, confirm the composer shows Auto review, have the scripted main model request a project-local bash write, answer the request carrying the `REVIEW_POLICY` system prompt with `{"risk":"low","decision":"allow"}`, then assert the file and final response. Assert one reviewer request preceded execution.
- [x] **Step 3: Verify RED.** Run `node --test plugins/test/default-auto.test.js bundle/test/default-auto.test.js`; expect module/row failures. Run `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/default-auto.test.mjs`; expect the Auto selection/reviewer assertions to fail.
- [x] **Step 4: Implement the minimal plugin and wiring.** Add the lifecycle listener, package export, and ordered bundle rows. Add the test-only profile opt-out to `mockProviderPatch` without changing production configuration semantics. Update the existing sandbox-default README wording so it does not misrepresent Auto.
- [x] **Step 5: Verify GREEN.** Rerun both focused commands from Step 3 and confirm all pass.
- [x] **Step 6: Verify the branch.** Run `npm test`, inspect every failure and the final diff, request a fresh-context review, and fix all Critical or Important findings.
- [ ] **Step 7: Commit and open the PR.** Commit the source, tests, design, and plan with an imperative subject; push `default-auto-permission` and open a PR with before/after evidence and the full-suite result.
