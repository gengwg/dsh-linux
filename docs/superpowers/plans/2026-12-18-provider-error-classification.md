# Provider Error Classification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve accurate OpenRouter content-filter and budget failures instead of misreporting every HTTP 403 as an invalid API key.

**Architecture:** Apply an anchor-guarded local patch to `classifyPiAiError` in the pinned `dsh-llm-pi-ai` source and shipped JavaScript. Existing UI and retry policy code then handle `INVALID_REQUEST` and `QUOTA` without another behavioral fork.

**Tech Stack:** Node.js ESM, `node:test`, TypeScript/JavaScript runtime patches, headless DSH with a local OpenAI-compatible mock endpoint.

**Spec:** `docs/superpowers/specs/2026-12-18-provider-error-classification-design.md`

## Global Constraints

- Do not rewrite history, change guardrails, add dependencies, commit, or push.
- Preserve `AUTH` for ordinary 401 and unrecognized 403 responses.
- Apply the same mapping to `src/stream.ts` and `lib/index.js`; reject upstream drift without partial writes.
- Use the existing development-install and upgrade patch ordering, after model failover and before E2E.

## Review Focus

- A generic 403 must remain `AUTH`; pin it in the classifier test.
- A 401 must remain `AUTH`; pin it in the classifier test.
- A message-prefixed content-filter 403 with no status argument must become `INVALID_REQUEST`; pin it in the classifier test.
- A budget 403 must become `QUOTA`; pin it in both classifier and headless tests.
- Changed classifier anchors must produce no partial writes; pin it in the patch drift test.

---

### Task 1: Classify guardrail failures at the provider seam

**Files:**
- Create: `scripts/patch-provider-error-classification.mjs`
- Create: `pipeline/test/provider-error-classification-patch.test.mjs`
- Create: `test/e2e/provider-error-classification.test.mjs`
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs`
- Modify: `pipeline/test/account-launcher-patch.test.mjs`

**Interfaces:**
- Consumes: Existing `classifyPiAiError(message: string, status?: number, rawStopReason?: string): BuiltinLlmFailureCode`; `makeHome`, `runDsh`, `mockProviderPatch`, and `startMockLlm` test helpers.
- Produces: `PROVIDER_ERROR_CLASSIFICATION_EDITS` and `patchProviderErrorClassification(runtimeRoot)` for patch tests and installers.

- [ ] **Step 1: Write failing patch and headless tests**

Cover exact mappings: content-filter 403 → `INVALID_REQUEST`, budget 403 → `QUOTA`, generic 403/401 → `AUTH`, and message-prefixed content-filter 403 → `INVALID_REQUEST`. Assert patch idempotency, no partial drift writes, installer/upgrade ordering, one mock request per headless rejection, and final JSON error codes.

- [ ] **Step 2: Run the tests to verify RED**

Run: `node --test pipeline/test/provider-error-classification-patch.test.mjs test/e2e/provider-error-classification.test.mjs`
Expected: patch import fails because the new patcher is absent; after its skeleton exists, the unpatched headless events report `AUTH` instead of the expected codes.

- [ ] **Step 3: Implement and wire the minimal patch**

In both upstream files, preserve `AUTH` for every 401, map a 403 with quota or `budget limit exceeded` wording to `QUOTA`, return `INVALID_REQUEST` for a 403 whose message contains `Request blocked by content filter`, and preserve `AUTH` for other 403 responses. Keep the existing quota detector for non-authentication statuses. Add exact before/after anchors and all-or-nothing writes. Invoke the patcher after model failover in `scripts/dev-install.sh` and `pipeline/upgrade.mjs`, updating the expected install command list.

- [ ] **Step 4: Run focused tests to verify GREEN**

Run: `scripts/dev-install.sh && node --test pipeline/test/provider-error-classification-patch.test.mjs test/e2e/provider-error-classification.test.mjs`
Expected: all focused tests pass; headless content-filter and budget cases each make one request and return the expected final code.

- [ ] **Step 5: Run the complete suite and review**

Run: `npm test`
Expected: PASS with no new failures; compare any failure against the clean baseline job. Inspect `git diff --check`, `git status --short`, and the final diff. Request a fresh reviewer’s findings and address actionable correctness issues without committing or pushing.
