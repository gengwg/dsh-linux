# Session Workspace Drag Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an inactive existing Session be dragged onto another Workspace, durably moving both its sidebar membership and its future working directory.

**Architecture:** Add one hash-checked, idempotent runtime patch after the existing Workspace activity patch. Extend the existing `workspace/insertSessionBefore` operation for cross-Workspace moves, add explicit `movedSessionIds` membership to Workspace records, and wire Workspace headers as drop targets in the existing client bundle.

**Tech Stack:** Node.js `node:test`, JavaScript patch scripts, TypeScript/React published sources, Electron/CDP end-to-end tests, npm runtime packages.

**Spec:** `docs/superpowers/specs/2026-12-18-session-workspace-drag-design.md`

## Global Constraints

- Start from `origin/main` (0.3.0-rc.4) through `using-git-worktrees`; do not touch the dirty source checkout.
- Run `scripts/setup.sh` in the new worktree before `npm test`.
- Do not add third-party dependencies, commit, push, install over the running rc.3 GUI, or restart it without explicit user requests.
- Preserve original Session headers, history, ordinary worktree behavior, same-Workspace reorder, and composer reference drops.
- Apply the new patch only after `patch-workspace-activity-order.mjs`; reject drift before partial writes and remain idempotent.
- Use the existing Workspace toast and all eight existing locale dictionaries for move-failure copy.

## Review Focus

- Active turns, descendants, jobs, or schedules: expect refusal before directory or membership writes; pin in Task 2 Step 1.
- Cold Sessions: expect a drop to resume the Agent without a model call and move successfully; pin in Task 2 Step 1 and Task 4 Step 1.
- Restart with an explicit move, including crash-left raw duplicate accounting: expect exactly one visible owner; pin in Task 1 Step 1 and Task 4 Step 1.
- Membership failure after the directory commit: expect the old effective directory restored or an explicit rollback failure; pin in Task 2 Step 1.
- Same-Workspace drags, blank/archived rows, composer copies, and unrelated directory changes: expect existing behavior; pin in Tasks 1 Step 1, 3 Step 1, and 4 Step 1.

---

### Task 1: Durable Explicit Workspace Membership

**Files:**
- Create: `scripts/patch-session-workspace-move.mjs`
- Create: `pipeline/test/session-workspace-move-patch.test.mjs`
- Runtime targets patched by the script: `@deepseek-ai/dsh-workspace/src/{spec.ts,types.ts,entity.ts,index.ts}`, corresponding `lib/index.js` and declarations.

**Interfaces:**
- Produces `moveAccount(record, sessionId)` and `detachAccount(record, sessionId)` JavaScript helpers for staged-runtime tests.
- Produces `WorkspaceRegistry.moveSession(sessionId, targetWorkspaceId, beforeSessionId?): Promise<Workspace>` for Task 2.
- Workspace records gain `movedSessionIds: SessionId[]`, defaulted to `[]`; an explicitly moved id survives header-path filtering and restart.

- [ ] **Step 1: Write failing staged-runtime tests**

Cover old-record parsing with no marker, `moveAccount` prepending and marking, `detachAccount` removing both id forms, explicit membership after reindex/restart, exactly-one-owner validation for crash-left duplicates, and unchanged header-path membership when no explicit move exists. Add source/bundle integration, idempotence, and no-partial-write checks for these files.

- [ ] **Step 2: Run the tests and confirm RED**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs`
Expected: FAIL because the patch module does not exist.

- [ ] **Step 3: Implement the registry patch**

In `scripts/patch-session-workspace-move.mjs`, add guarded source/bundle replacements that default `movedSessionIds`, honor it in entity filtering/pruning and filtered-candidate reporting, and implement serialized `moveSession` with insertion before the optional Session anchor (prepend when omitted) plus stale-source cleanup. Preserve raw-duplicate validation only when exactly one record explicitly owns the id. Stage all writes only after every anchor and output hash validates.

- [ ] **Step 4: Run the focused tests and inspect the staged diff**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs`
Expected: all Task 1 tests PASS; repeated patching is byte-identical.

### Task 2: Host Move Orchestration

**Files:**
- Modify: `scripts/patch-session-workspace-move.mjs`
- Modify: `pipeline/test/session-workspace-move-patch.test.mjs`
- Runtime targets: `@deepseek-ai/dsh-api-workspace-controller/package.json`, `src/{index.ts,commands.ts}`, corresponding `lib/index.js` and declarations as needed.

**Interfaces:**
- Consumes `WorkspaceRegistry.moveSession(sessionId, targetWorkspaceId, beforeSessionId?)` from Task 1.
- Extends `WorkspaceCommands.insertSessionBefore(request)` only when the target does not already account the Session.
- Adds existing-package Host coupling to `sessionController` and `workingDirectory`; no new Remote endpoint or Client command signature.

- [ ] **Step 1: Add failing Host-orchestration tests**

Use fakes around the patch's exported orchestration helper to assert: cold resolution succeeds without prompting; active `workspace/session-activity` rejects before writes; same-Workspace reorder never resolves or changes directory; successful cross-Workspace order is activity check -> directory set -> registry move; membership failure restores the previous directory; rollback failure is surfaced.

- [ ] **Step 2: Run the focused tests and confirm RED**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs`
Expected: the new orchestration cases FAIL.

- [ ] **Step 3: Extend the existing Workspace command**

Patch `WorkspaceController.inject` for `sessionController` and `workingDirectory` and declare the existing-package peers. Resolve the Agent through `sessionController.resolveAgent`, reuse the activity waterfall and `WorkspaceActiveSessionError` mapping, save the previous effective directory, call `workingDirectory.set(agent, workspace.path)`, then Task 1's registry move with `request.beforeSessionId`. Roll back the directory on membership failure; leave same-Workspace reorder byte-for-byte on its existing logical path.

- [ ] **Step 4: Run Task 1 and Task 2 tests**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs`
Expected: all registry and Host-orchestration tests PASS.

### Task 3: Workspace Header Drop Interaction

**Files:**
- Modify: `scripts/patch-session-workspace-move.mjs`
- Modify: `pipeline/test/session-workspace-move-patch.test.mjs`
- Runtime targets: `@deepseek-ai/dsh-client-ui-workspace/src/client/{index.ts,locales.ts,contract/slots.ts,toast/register.ts,rows/WorkspaceBrowser.tsx,rows/Rows.tsx,rows/WorkspaceBrowser.module.css,rows/Rows.module.css}`, corresponding shipped `lib/client.js` and declarations.

**Interfaces:**
- Adds `moveSessionToWorkspace(sessionId, targetWorkspaceId): Promise<void>` to `WorkspaceBrowserInjected`, implemented with existing `workspaces.insertSessionBefore(targetWorkspaceId, sessionId)`.
- Adds `RowToast { kind: 'sessionMoveFailed'; message: string }` and `toast.sessionMoveFailed` in zh, en, ja, es, fr, de, ru, and pt.

- [ ] **Step 1: Add failing client integration tests**

Assert the staged source and shipped bundle both contain the injected move callback, cross-account Workspace-header drag/drop handlers, target highlight, success expansion, failure notice, and locale entries. Assert same-account reorder still uses `commitSessionDrag`, blank/archived rows remain undraggable, and composer `copy` behavior is untouched.

- [ ] **Step 2: Run the focused tests and confirm RED**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs`
Expected: client integration cases FAIL.

- [ ] **Step 3: Implement the client patch**

Thread the move callback into `SessionTree`. On a different accessible Workspace header, accept only an active nonblank Session drag, show a non-layout-shifting highlight, and commit once on drop. Clear drag state before the Promise, expand only after success, and notify on rejection. Keep the existing document-level copy/move disambiguation and Workspace-row reorder handlers intact.

- [ ] **Step 4: Run all patch tests**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs`
Expected: all source, bundle, locale, idempotence, and drift tests PASS.

### Task 4: Install Wiring and Real Electron Verification

**Files:**
- Create: `test/e2e/session-workspace-move.test.mjs`
- Create: `pipeline/test/session-workspace-move-wiring.test.mjs`
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs`
- Modify: `README.md` only if its local-patch inventory names this patch family.

**Interfaces:**
- Runs `node scripts/patch-session-workspace-move.mjs runtime` immediately after Workspace activity ordering and before E2E in development and upgrade paths.
- Exercises Task 2's existing `workspace/insertSessionBefore` wire operation and Task 3's drag UI through the real Electron app.

- [ ] **Step 1: Write the failing wiring and Electron tests**

The Electron case creates `proj` and `other`, sends two prompts in `proj`, drags the newer Session before the older one and asserts same-Workspace reorder, then drags it onto `other`. Assert the source no longer contains it and the expanded target does, reload and assert durable membership, then execute a real command that writes a marker under `other`. Active-work refusal remains covered by Task 2's Host test rather than a timing-sensitive UI fixture.

- [ ] **Step 2: Run wiring and Electron tests to confirm RED**

Run: `node --test pipeline/test/session-workspace-move-wiring.test.mjs`
Run: `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/session-workspace-move.test.mjs`
Expected: wiring FAILS because the patch is absent; Electron FAILS because no Workspace accepts the Session drop.

- [ ] **Step 3: Wire the patch and implement the E2E fixture**

Add the ordered installer/upgrade call and use existing `launchApp`, `makeHome`, mock-provider, Zenity, and CDP mouse helpers. Keep mock LLM rules limited to model replies/tool requests; use real Host registry, working-directory, sandbox, and filesystem behavior.

- [ ] **Step 4: Run focused verification**

Run: `node --test --test-concurrency=1 pipeline/test/session-workspace-move-patch.test.mjs pipeline/test/session-workspace-move-wiring.test.mjs`
Run: `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/session-workspace-move.test.mjs test/e2e/workspace-order.test.mjs`
Expected: all PASS with zero skipped tests; the marker exists only under `other`, and reload preserves membership.

- [ ] **Step 5: Run the full repository gate and review the final diff**

Run: `npm test`
Expected: PASS; report exact totals and any environment skips. Review the final diff and test output with a fresh reviewer, fix findings, and rerun affected tests. Do not commit or push unless the user explicitly asks.
