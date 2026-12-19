# Review Severity Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fail a PR check only while unresolved review threads carry High or Medium badges, allowing Low findings.

**Architecture:** A dependency-free Node script queries all review-thread pages through GitHub GraphQL and classifies their first-comment badges. A separate base-only `pull_request_target` workflow prevents a PR from rewriting its own check. It activates after merge and becomes required only after its behavior is verified on a later PR.

**Tech Stack:** Node 24 built-ins, GitHub GraphQL, Node test, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-18-review-severity-gate-design.md`

## Global Constraints

- Block only unresolved High/Medium badges; resolved threads and Low never block.
- Fail closed on API errors, GraphQL errors, and missing PR data.
- Use no dependencies and do not modify the shared reusable review workflow.
- Make `severity-gate` required only after it passes on its own PR; confirm existing required contexts before editing them.

## Review Focus

- Unresolved High and Medium findings each fail, with thread IDs and severity reported.
- Low, resolved High/Medium, and plain prose mentioning severity pass.
- Two pages of threads produce one complete result without duplicates.
- HTTP, GraphQL, and missing-PR failures reject rather than silently pass.
- The real workflow runs after OCR review and can be rerun after resolution.

---

### Task 1: Severity classifier, GitHub reader, and workflow

**Files:**
- Create: `.github/scripts/check-review-severity.mjs`
- Create: `pipeline/test/review-severity-gate.test.mjs`
- Modify: `.github/workflows/ocr-review.yml`
- Include: the approved design and this plan under `docs/superpowers/`.

**Interfaces:**
- Export `collectBlockingThreads({ owner, repo, pullNumber, token, fetchImpl })` returning `{ id, severity }[]`.
- Export `run()` returning an exit code and logging each blocking thread or a success message.
- The workflow passes `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, and `PR_NUMBER` from the event.

- [x] **Step 1: Write failing tests.** Cover High, Medium, Low, resolved badges, unrelated severity prose, two-page pagination, and HTTP/GraphQL/missing-PR failures. Verify the module is absent and cases fail for the intended reasons.
- [x] **Step 2: Implement the script.** Page through `reviewThreads(first: 100)`, inspect only the first comment's `![kind · high|medium]` badge, deduplicate by thread ID, and fail closed on incomplete data. Return 1 with blocking IDs or 0 when none exist.
- [x] **Step 3: Add the workflow job.** Run `node .github/scripts/check-review-severity.mjs` in `severity-gate`, with `needs: review`, using only the PR event's token and number.
- [x] **Step 4: Verify.** Run `node --test pipeline/test/review-severity-gate.test.mjs`, then the full repository suite and YAML parsing. Inspect the real job on the PR and rerun it after any blocking finding is resolved.
- [ ] **Step 5: Review, merge, and protect.** Request fresh-context review, commit and open a PR. The base-only gate cannot self-run on its introduction PR, so rely on focused tests and the other CI checks there. Squash merge once green, then verify the gate on a later PR before making `severity-gate` required while preserving confirmed existing contexts.
