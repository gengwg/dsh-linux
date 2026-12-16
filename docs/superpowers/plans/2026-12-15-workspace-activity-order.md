# Workspace Activity Ordering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the existing Last updated mode promote Workspaces by their newest Session activity while preserving durable Manual ordering and a clean upstream-removal path.

**Architecture:** Add a pure Workspace recency projection to upstream's shipped Workspace browser source and invoke it before Session ordering. Apply the same behavior to the published client bundle through one idempotent, fail-loud dsh-linux runtime patch; do not touch Host state or replace the sidebar.

**Tech Stack:** Node 24, `node:test`, TypeScript/TSX shipped source, bundled browser JavaScript, Electron/CDP under Xvfb.

**Spec:** `docs/superpowers/specs/2026-12-15-workspace-activity-order-design.md`

## Global Constraints

- Reuse the existing `SessionOrderBy = 'manual' | 'updated'`; no new setting or dependency.
- Workspace rank is the maximum member `SessionSummary.updatedAt`; zero for no known members, incoming Host order for ties.
- Blank Sessions never contribute a timestamp; a prompt or steer is required.
- Workspace Tree keeps all parent/child relationships; ranking affects siblings only.
- Workspace dragging in Last updated computes the desired post-drop order, applies it from last to first, rolls back on failure, and selects Manual with the current complete Session orders only after success.
- The patch updates `src/` and `lib/` together, is idempotent, and rejects unrecognized upstream anchors.
- Whole-artifact hashes reject any unrecognized upstream implementation, even when it reuses local function names.
- Track upstream #15783; remove the local patch and call sites together after equivalent upstream behavior is verified.
- Do not commit or push.

## Review Focus

- A Workspace whose only newest timestamp belongs to an archived Session must still use that timestamp (Task 1 ranking test).
- Missing summaries and empty Workspaces must rank zero without dropping Workspaces or destabilizing ties (Task 1 ranking test).
- Equal ranks must preserve Host order rather than sort by title or creation time (Task 1 ranking test).
- Nested Workspaces must remain nested while sibling order follows recency (Tasks 1 and 3).
- Workspace dragging in recency mode must select Manual before the Host mutation and preserve Session orders (Tasks 1 and 3).
- Changed upstream source or bundle anchors must stop installation/upgrades rather than silently applying a partial patch (Task 1 drift test).

---

### Task 1: Recency projection and removable runtime patch

**Files:**
- Create: `scripts/patch-workspace-activity-order.mjs`
- Create: `pipeline/test/workspace-activity-order-patch.test.mjs`

**Interfaces:**
- Consumes: installed `@deepseek-ai/dsh-client-ui-workspace` source and `lib/client.js` from DSH 0.3.0-rc.1.
- Produces: `patchWorkspaceActivityOrder(runtimeRoot: string): void`; patched `src/client/workspace-recency.js` exports `orderWorkspacesByRecency(workspaces, summaries)` for focused tests.

- [ ] **Step 1: Write the failing focused tests**

Stage a temporary copy of the real package. Tests import the patched `src/client/tree.ts` and assert:

- newest member wins: Workspace `a=[100,300]`, `b=[250]` => `a,b`;
- unknown summaries and no members rank zero; equal ranks keep input order;
- archived member timestamps count; input arrays and Workspace objects are not mutated;
- blank Sessions do not promote their Workspace before a prompt;
- a nested fixture keeps `parent -> child` while sorting siblings by rank;
- the component and bundle call the helper before mapping Session order;
- a Workspace drag wrapper selects Manual with current Session orders before invoking the existing mutation;
- running the patch twice is byte-identical; changing either source or bundle anchor throws.

- [ ] **Step 2: Verify the tests fail**

Run: `node --test pipeline/test/workspace-activity-order-patch.test.mjs`
Expected: FAIL because the patch module does not exist.

- [ ] **Step 3: Implement the minimal patch**

Add exact-anchor replacements for:

- `src/client/workspace-recency.js`: pure `orderWorkspacesByRecency(workspaces, summaries)` returning a new, stably ranked Workspace array.
- `src/client/rows/WorkspaceBrowser.tsx`: rank `workspaces` before `orderedWorkspaces` only when `orderBy === 'updated'`; before a recency-mode drop, save that visible order through the existing Host mutation and select Manual using `activeSessionOrders`.
- `lib/client.js`: identical behavior in the shipped bundle.
- Export only the pure helper from the staged source for testing; do not add a runtime package or setting.

- [ ] **Step 4: Verify the focused tests pass**

Run: `node --test pipeline/test/workspace-activity-order-patch.test.mjs`
Expected: PASS, including idempotence and changed-anchor rejection.

### Task 2: Installation and upgrade wiring

**Files:**
- Create: `pipeline/test/workspace-activity-order-wiring.test.mjs`
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs`
- Modify: `README.md`
- Modify: `pipeline/test/account-launcher-patch.test.mjs` only if its exact installer command list needs the added call.

**Interfaces:**
- Consumes: Task 1 `patchWorkspaceActivityOrder(runtimeRoot)`.
- Produces: every refreshed development or candidate runtime receives the patch before E2E execution.

- [ ] **Step 1: Write failing wiring assertions**

Assert both installers call `scripts/patch-workspace-activity-order.mjs` after runtime installation and before E2E, and README links the local behavior to #15783 plus the removal rule.

- [ ] **Step 2: Verify wiring assertions fail**

Run: `node --test pipeline/test/workspace-activity-order-wiring.test.mjs`
Expected: FAIL on the missing installer calls/documentation.

- [ ] **Step 3: Wire installation and document ownership**

Invoke the patch from `scripts/dev-install.sh` and the candidate setup in `pipeline/upgrade.mjs`; update any exact command-list fixture. Document Last updated Workspace behavior, Manual drag behavior, and the upstream removal path without adding operational complexity.

- [ ] **Step 4: Verify wiring and existing patch tests pass**

Run: `node --test pipeline/test/workspace-activity-order-wiring.test.mjs pipeline/test/workspace-activity-order-patch.test.mjs pipeline/test/account-launcher-patch.test.mjs`
Expected: PASS.

### Task 3: Real desktop end-to-end coverage

**Files:**
- Create: `test/e2e/workspace-order.test.mjs`
- Modify: `test/support/cdp.mjs` only if a generic mouse-drag helper is needed; reuse `page.send` directly otherwise.

**Interfaces:**
- Consumes: existing `launchApp`, `startMockLlm`, `makeHome`, `fakeZenity`, `openWorkspace`, and Task 2 patched runtime.
- Produces: repeatable proof of grouped/tree recency promotion and Workspace drag selecting Manual.

- [ ] **Step 1: Write the failing E2E test**

Launch the real Electron app with two project directories and a scripted model. Send a prompt in the older Workspace and assert its row precedes the other. Verify a blank Session does not promote its Workspace. Switch to Workspace Tree, assert the same sibling ordering and unchanged nesting. Drag `childA` before `childB` with real mouse events; assert a durable result distinct from both the previous Host order and recency order, then verify later activity does not reorder it.

- [ ] **Step 2: Verify the test fails on unpatched behavior**

Run: `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/workspace-order.test.mjs`
Expected: FAIL at the initial Workspace promotion assertion; preserve the failure output.

- [ ] **Step 3: Run against the patched runtime**

Run `scripts/dev-install.sh`, then repeat the same command.
Expected: PASS for grouped order, tree hierarchy/order, and Manual drag behavior. Debug the application rather than weakening assertions if it fails.

- [ ] **Step 4: Independently repeat the desktop flow**

Use the focused E2E test as the reproducible desktop check and inspect the served bundle to confirm it contains the patched behavior. No screenshot is required unless layout diagnosis needs one.

### Task 4: Full verification, research note, and final review

**Files:**
- Create: `docs/research/2026-12-15-workspace-recency-ordering.md`
- Modify: implementation files only for findings revealed by verification/review.

**Interfaces:**
- Consumes: all prior tasks and primary-source industry research.

- [ ] **Step 1: Record relevant industry evidence**

Save a short primary-source note comparing recency presentation with durable manual ordering; state plainly if no useful neocloud precedent exists. Use only findings that affect or validate this design.

- [ ] **Step 2: Run the complete repository suite**

Run: `npm test`
Expected: PASS with no skipped required assertions and no new failures. Compare any unrelated failure with the clean baseline before changing code.

- [ ] **Step 3: Review the final diff and upstream exit**

Inspect `git diff --check` and the complete diff. Verify the patch touches only the intended browser behavior, installer hooks, tests, and docs; confirm the removal instructions cover script, tests, call sites, the account-launcher command-list line, and local documentation. Run an independent fresh-context review and address actionable findings.

- [ ] **Step 4: Report verified outcome**

Report exact focused/E2E/full-suite results, assumptions (updatedAt semantics, archived membership, stable ties), and any remaining upstream-watch attention. Do not claim commit, push, release, or upstream adoption.
