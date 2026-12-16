# Hosted-Provider Network Retry Defaults Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Preserve active agent turns through long network outages by default in DSH for Linux and in the developer's current OpenRouter profile.

**Architecture:** Preserve each provider's existing retry policy, then use a downstream `agent/request-error` listener to extend only network failures after DSH declines another attempt. Track attempt and wall-clock budgets through durable retry events. Install the same listener from a stable path for the currently installed older app.

**Tech Stack:** CommonJS/ES modules, Cordis YAML patches, Node test runner, DSH plugin bundles.

**Spec:** `docs/superpowers/specs/2026-12-15-network-retry-defaults-design.md`

**Review correction:** Tasks 1–3's provider-configuration approach is superseded by Task 5. Independent review showed that explicit `retryableCodes` replace DSH's defaults and that an attempt count alone is not a wall-clock bound.

## Global Constraints

- Preserve DSH's default six retryable codes and their existing provider budgets. The extension adds at most 720 attempts and six hours only for `TIMEOUT` and `TRANSPORT`.
- Do not override `maxRetries: 0`, `mode: always`, an explicit code exclusion, or Ollama.
- Extension backoff: 5000 ms initially, 30000 ms maximum, 0.2 jitter; elapsed budget: 21600000 ms.
- Do not change local Ollama, existing model selections, provider catalogs, endpoints, or credential references.
- Do not commit, push, or open a PR.
- The worktree is based on `origin/main`; the source checkout's local commits and untracked files stay untouched.

## Review Focus

- Existing rate-limit/server recovery must not become terminal, pinned by running the real upstream executor in Task 5.
- Permanent provider failures and explicit route exclusions must remain terminal, pinned by listener tests in Task 5.
- A local Ollama outage must not acquire the hosted six-hour retry budget, pinned in Task 1.
- The native DeepSeek route must use the same values rather than a drifting copy, pinned by composed-profile assertions in Task 2.
- The current-profile override must not replace the model selection or provider catalog, checked in Task 3.
- Installation alone must not be reported as rendered UI verification, checked in Task 4.

---

### Task 1: Shared hosted-route retry policy

**Files:**
- Modify: `plugins/src/settings.cjs`
- Modify: `plugins/test/settings.test.js`

**Interfaces:**
- Produces: `networkRetryPolicy(): { mode: 'normal', maxRetries: 720, retryableCodes: ['TIMEOUT', 'TRANSPORT'], backoff: { initialDelayMs: 5000, maxDelayMs: 30000, jitterRatio: 0.2 } }`, returning a fresh object per call.
- Consumes: existing `llmProviders(env)` route generation.

- [x] **Step 1: Write the failing unit test**

Update the existing exact OpenRouter route expectation and add a test asserting the exact policy on OpenRouter and Anthropic routes, no `retryPolicy` on Ollama, and independent policy objects between routes. Continue using the existing `llmProviders(env)` import.

- [x] **Step 2: Verify the test fails for the missing helper**

Run: `node --test plugins/test/settings.test.js`

Expected: FAIL with an assertion showing that hosted routes have no `retryPolicy`.

- [x] **Step 3: Implement the shared helper and route defaults**

Add and export the CommonJS helper for the later bundle task, and call it in the OpenRouter and Anthropic route definitions. Leave DeepSeek's empty pi-ai route and `ollamaRoute()` unchanged.

- [x] **Step 4: Verify the unit test passes**

Run: `node --test plugins/test/settings.test.js`

Expected: PASS with no warnings.

### Task 2: Native DeepSeek and composed-profile defaults

**Files:**
- Modify: `bundle/cordis.patch.yml`
- Create: `bundle/test/network-retry.test.js`
- Test: `bundle/test/network-retry.test.js`

**Interfaces:**
- Consumes: `networkRetryPolicy()` from `dsh-linux-plugins/settings.cjs` and the existing `makeHome`/`runDsh` helpers.
- Produces: an `llm-deepseek` override whose only config field is the shared `retryPolicy`.

- [x] **Step 1: Write the failing composed-profile test**

Create a throwaway profile with hosted and Ollama providers, run `--dump-config`, and parse the result. Assert the exact retry policy on OpenRouter, Anthropic, and `llm-deepseek`, its absence on Ollama, and no missing-row patch warning.

- [x] **Step 2: Verify the test fails before the bundle override**

Run: `node --test bundle/test/network-retry.test.js`

Expected: FAIL because `llm-deepseek` has no configured `retryPolicy`.

- [x] **Step 3: Add the native DeepSeek override**

Add an `llm-deepseek` row to `bundle/cordis.patch.yml` using the same `networkRetryPolicy()` helper through the existing `createRequire(baseUrl)` pattern. Do not restate other DeepSeek configuration.

- [x] **Step 4: Verify composition passes**

Run: `node --test bundle/test/network-retry.test.js`

Expected: PASS with the exact policy on every hosted route and no patch warnings.

### Task 3: Current OpenRouter profile override

**Files:**
- Create, ignored local artifact: `vendor/openrouter-network-retry/package.json`
- Create, ignored local artifact: `vendor/openrouter-network-retry/cordis.patch.yml`
- Create, ignored local artifact: `vendor/openrouter-network-retry/locale/en.json`
- Create, ignored local artifact: `vendor/openrouter-network-retry/icon.svg`

**Interfaces:**
- Consumes: `@deepseek-ai/dsh-llm-pi-ai/provider` with `provider: openrouter` and the existing `OPENROUTER_API_KEY` credential reference.
- Produces: a configuration-only bundle named `@local/openrouter-network-retry` that supplies only the credential reference and Task 1's retry policy inlined, because the running older app does not have the new helper.

- [x] **Step 1: Author and validate the local bundle**

Add English title/description metadata and an original 36×36 SVG icon. Parse the manifest and locale JSON, parse the SVG as XML, and check its size is below 256 KiB. Keep the bundle inside the ignored `vendor` directory.

- [x] **Step 2: Install and inspect the bundle**

Install with `plugin_manager` `install_bundle` using the absolute local directory. Require `application: applied`; do not approve build scripts. Inspect the mounted provider row through `cordis_inspect` and verify its exact retry policy.

- [x] **Step 3: Verify preserved user state**

Read the existing default-model selection before and after installation and confirm it remains `openrouter` / `~moonshotai/kimi-pro-latest` with `reasoningEffort: max`. Confirm the override declares no `models`, `baseURL`, or `displayName`.

### Task 4: Full verification and review

**Files:**
- Review all Task 1–3 changes and local artifacts.

**Interfaces:**
- Consumes: the completed worktree diff and test output.

- [x] **Step 1: Run focused and complete tests**

Run: `node --test plugins/test/settings.test.js bundle/test/network-retry.test.js`

Expected: PASS.

Run: `npm test`

Expected: all stages PASS. Report any pre-existing or unrelated failure by name rather than hiding it.

- [x] **Step 2: Review the final diff and current-profile state**

Check that only the intended source, test, design, and plan files changed; the local bundle remains under ignored `vendor/`. Have a fresh reviewer inspect the diff for provider replacement, permanent-failure retries, Ollama behavior, and configuration-patch semantics. Fix or answer every finding.

- [x] **Step 3: Report verification limits**

Report the installed bundle and live row, test results, unchanged model selection, and that icon/metadata rendering was not visually verified. Do not commit or open a PR.

### Task 5: Review correction — downstream network-only extension

**Files:**
- Modify: `plugins/src/settings.cjs`
- Modify: `plugins/test/settings.test.js`
- Modify: `plugins/package.json`
- Modify: `bundle/cordis.patch.yml`
- Modify: `bundle/test/network-retry.test.js`
- Modify: `docs/superpowers/specs/2026-12-15-network-retry-defaults-design.md`
- Create: `plugins/src/network-retry.js`
- Create: `plugins/test/network-retry.test.js`
- Create, ignored local artifact: `vendor/dsh-network-retry/`
- Create, stable installed source outside the worktree: `/home/gengwg/.local/share/dsh-network-retry/`

**Interfaces:**
- Consumes: DSH's `agent/request-error` waterfall after `dsh-llm-retry`, provider `retryPolicy`, and durable `llm/retry` / `llm/retry-started` events.
- Produces: `dsh-linux-plugins/network-retry` with `apply(ctx, config, internals?)`; default config `{ maxRetries: 720, maxElapsedMs: 21600000, backoff: { initialDelayMs: 5000, maxDelayMs: 30000, jitterRatio: 0.2 }, excludedProviders: ['ollama'] }`.

- [x] **Step 1: Write failing preservation and recovery tests**

Restore route-generation expectations to no `retryPolicy`, and require the composed profile to leave provider retry configuration untouched while mounting the extension. Add listener tests that run the real upstream executor first and assert: two default `RATE_LIMIT` retries followed by no extension; two default `TIMEOUT` retries followed by two extension retries; permanent-code, excluded-code, zero-budget, Ollama, elapsed-budget, and cancellation behavior.

- [x] **Step 2: Verify the new tests fail for the intended reasons**

Run: `node --test plugins/test/settings.test.js bundle/test/network-retry.test.js plugins/test/network-retry.test.js`

Expected: route assertions fail on the superseded provider policy, and listener assertions fail because `network-retry.js` does not export `apply` yet.

- [x] **Step 3: Implement the downstream listener and remove provider overrides**

Revert the settings helper and DeepSeek retry row. Implement delegation, eligibility, attempt/elapsed budgets, durable events, projection reconstruction, cancellation, and disposal. Export and mount the listener with Ollama excluded by default.

- [x] **Step 4: Verify all focused tests pass**

Run the Step 2 command again. Expected: PASS with no warnings.

- [x] **Step 5: Install the corrected listener from a stable path**

Validate the standalone package, copy it to `/home/gengwg/.local/share/dsh-network-retry`, install that directory with `plugin_manager`, and inspect the mounted `dsh-linux-network-retry-local` row. Require `application: applied` and unchanged model selection. Remove `@local/dsh-network-retry` after upgrading to a DSH for Linux build that mounts `dsh-linux-network-retry` itself.

- [x] **Step 6: Rerun full verification and review**

Run `npm test`, inspect the final diff, and address every Critical/Important reviewer finding with its own RED→GREEN test. Record the real attempt/time/cost ceiling in the final report.
