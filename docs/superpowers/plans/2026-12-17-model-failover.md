# Model Failover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add ordered, durable provider/model fallback after transient request failures without replaying partial assistant output.

**Architecture:** Extend `agent-loop` with a provider-keyed `modelFallbacks` map and perform selection at its existing failed-attempt boundary. Carry the behavior through an exact-anchor runtime patch used by development installs and upgrades.

**Tech Stack:** TypeScript source shipped by DSH, bundled JavaScript, Schemastery, Node test, local OpenAI-compatible HTTP fixtures.

**Spec:** `docs/superpowers/specs/2026-12-17-model-failover-design.md`

## Global Constraints

- No new dependencies, commits, pushes, or direct edits to `main`.
- Existing same-provider retry behavior remains unchanged.
- No fallback for aborted requests, non-retryable codes, or attempts with visible assistant blocks.
- Patch `src/` and `lib/` together; changed upstream content must stop installation.
- Keep provider examples generic and the public repository free of private details.

## Review Focus

- Partial stream: preserve the failed attempt and do not call the fallback.
- Cycle: two providers naming each other must each be tried at most once per step.
- Non-retryable error: return the original failure without selecting another model.
- Resume: headless configured-default precedence remains intact and failover recovers again if the primary is selected.
- Upgrade drift: changed source, bundle, or declaration content must fail before any staged file is written.

---

### Task 1: Executable failover specification

**Files:**
- Modify: `test/support/mock-llm.mjs`
- Create: `test/e2e/model-failover.test.mjs`

**Interfaces:**
- Extend scripted replies with HTTP errors and premature stream closure.
- Configure `agent-loop.modelFallbacks` as `Record<string, Array<{ provider: string; model: string; reasoningEffort?: string }>>`.

- [ ] Write tests for retry-then-fallback, sticky next-step selection, recovery after resume, partial-output refusal, non-retryable refusal, and cycle termination.
- [ ] Run `node --test test/e2e/model-failover.test.mjs` and confirm failures show the secondary route was never called.

### Task 2: Fail-loud runtime patch and behavior

**Files:**
- Create: `scripts/patch-model-failover.mjs`
- Create: `pipeline/test/model-failover-patch.test.mjs`
- Modify at install time: `runtime/node_modules/@deepseek-ai/dsh-agent-loop/src/index.ts`
- Modify at install time: `runtime/node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts`
- Modify at install time: `runtime/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js`
- Modify at install time: `runtime/node_modules/@deepseek-ai/dsh-agent-loop/lib/types/index.d.ts`

**Interfaces:**
- `patchModelFailover(runtimeRoot: string): void` validates pristine or patched hashes and writes all four files atomically after every transform succeeds.
- The agent loop calls `this.model.select(target)`, updates the current step selection, and retries with the target's adapter defaults.

- [ ] Write patch tests for source/bundle/type integration, idempotence, and drift rejection without partial writes.
- [ ] Run `node --test pipeline/test/model-failover-patch.test.mjs` and confirm the patch module is missing.
- [ ] Implement the schema and failed-attempt selection logic in the patch script; apply it to `runtime/`.
- [ ] Run the patch tests and E2E suite; confirm both pass.

### Task 3: Installer, upgrade, and operator documentation

**Files:**
- Modify: `scripts/dev-install.sh`
- Modify: `pipeline/upgrade.mjs`
- Modify: `pipeline/test/model-failover-patch.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Both install paths invoke `scripts/patch-model-failover.mjs runtime` after existing runtime patches and before E2E.

- [ ] Add failing wiring and README assertions.
- [ ] Add both call sites and document configuration, eligibility, sticky selection, partial-output behavior, and patch removal when upstream provides equivalent behavior.
- [ ] Run focused tests, `npm test`, and inspect the final diff and working tree.
