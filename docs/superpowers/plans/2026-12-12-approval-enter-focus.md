# Approval Enter Focus Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto-focus each new Linux approval once so plain `Enter` allows it.

**Architecture:** Extend the existing page-key injection with a one-shot-per-card
  `MutationObserver`. Reuse DSH's focused-card keyboard behavior and verify it in
the real Electron app over CDP.

**Tech Stack:** JavaScript, Electron, Chrome DevTools Protocol, Node test runner.

**Spec:** `docs/superpowers/specs/2026-12-12-approval-enter-focus-design.md`

## Global Constraints

- No global Enter handler and no approval-policy changes.
- Focus each approval element at most once; keep `Ctrl+Shift+A` working.
- No new dependencies, commits, or pushes unless the user explicitly asks.

## Review Focus

- A user leaves the approval: `Enter` must not approve (Task 1, Step 1).
- Another editor or an open dialog keeps focus (Task 1, Step 1).
- Multiple mutations for one card must not repeatedly steal focus (Task 1,
  Step 3's one-shot element tracking).
- A new request must still focus after an earlier card disappears (Task 1,
  Step 3 tracks elements, not one global boolean).

---

### Task 1: Focus new approvals and prove keyboard behavior

**Files:**
- Modify: `shell/src/page-keys.js`
- Modify: `test/e2e/app.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: upstream `[data-approval-key]:not([aria-busy="true"])
  [data-approval-scroll]`, which is focusable and handles Enter/Escape.
- Produces: no public API; the injected script gains one-shot focus tracking.

- [ ] **Step 1: Write the failing end-to-end assertions**

  In the connector approval test, wait for the new card itself to become
  `document.activeElement`, then send plain `Enter` and expect the final answer.
  In the On-call approval test, blur the approval, send `Enter`, and assert that
  no SSH call occurs before clicking **Allow once**.
  Before creating that approval, insert synthetic approval nodes while a
  textarea and then a dialog button are focused; both must retain focus. After
  the blur, force a DOM mutation so the one-shot check is exercised, and verify
  `Ctrl+Shift+A` returns to the real approval.

- [ ] **Step 2: Run the focused test to verify it fails**

  Run: `node --test --test-concurrency=1 --test-name-pattern='sandboxed command runs' test/e2e/app.test.mjs`

  Expected: FAIL while waiting for the approval body to receive automatic focus.

- [ ] **Step 3: Implement one-shot auto-focus**

  In `installPageKeysScript`, share the existing approval selector and focus
  helper between `Ctrl+Shift+A` and a `MutationObserver`. Track focused target
  elements in a `WeakSet`; on initial installation and subsequent DOM mutations,
  scroll and focus only an unseen waiting approval target.

- [ ] **Step 4: Run the focused tests to verify they pass**

  Run: `node --test --test-concurrency=1 --test-name-pattern='sandboxed command runs|On-call appears' test/e2e/app.test.mjs`

  Expected: both tests PASS.

- [ ] **Step 5: Document the shortcut and run the complete suite**

  Update `README.md` to say new approvals take focus once and `Enter`/`Escape`
  answer them. Run `npm test` and inspect the complete result.

### Task 2: Submit the upstream request

**Files:**
- Create: `docs/superpowers/upstream/approval-enter-focus-request.md`

- [ ] **Step 1: Check the upstream feedback route and existing requests**

  GitHub Issues are disabled on `deepseek-ai/deepseek-harness`; its README
  directs feedback to GitHub Discussions. Search for a duplicate and use the
  feature template's Motivation and Behavior sections.

- [ ] **Step 2: Submit the request and record its URL**

  Submit a GitHub Discussion proposing focus on mount in
  `packages/client/ui-approval/src/client/ApprovalCard.tsx`, with the same
  one-shot behavior and safety tradeoff. If the available connector cannot
  create Discussions, save the ready-to-submit text and report that limitation
  rather than using browser credentials or an unauthenticated workaround.
