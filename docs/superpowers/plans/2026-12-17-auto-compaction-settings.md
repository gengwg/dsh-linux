# Automatic Compaction Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dsh-linux General Settings row that persists and applies automatic-compaction policy to every generated interactive preset after a full Host replacement.

**Architecture:** Store one `compaction` object in the existing dsh-linux `settings.json`. A validated Host route owns reads and writes, generated preset expressions read the same file at boot, and a Chat experience client row provides staged editing with explicit restart instructions.

**Tech Stack:** Node.js ESM/CommonJS, Cordis fetch routes, DSH generated `!!js` configuration, browser React through the existing handwritten client module, Node test runner, existing Electron e2e harness.

**Spec:** `docs/superpowers/specs/2026-12-17-auto-compaction-settings-design.md`

## Global Constraints

- Defaults are exactly `auto: true`, `thresholdRatio: 0.75`, `headroomTokens: 65536`, and `retainRatio: 0.16`.
- Ratios are in `(0, 1]`, `retainRatio < thresholdRatio`, and this UI requires integer `headroomTokens >= 1` because it does not expose `maxTokens`.
- `settings.json` is the only local persisted policy source; preserve every unrelated top-level setting.
- Do not patch upstream package sources or edit `bundle/generated/presets.patch.yml` by hand.
- Preserve upstream compaction config with object spread and fail generation if expected nested rows disappear.
- Local route, Host row, locale, and slot IDs use the `dsh-linux` namespace to avoid collisions with future upstream UI.
- Saving never implies live application. Copy requires **Quit with Stop tasks and quit, then relaunch**; ordinary Restart is insufficient.
- No new dependencies and no `maxTokens`, per-model, summarization, retry, or `retainTokens` editor.

## Review Focus

- Hand-edited or malformed `compaction` JSON: boot must use defaults rather than constructing an invalid engine (Task 1).
- Retention greater than or equal to threshold, zero/negative headroom, wrong types, unknown fields, and invalid JSON: reject without changing the saved file (Tasks 1–2).
- Upstream adds config or moves/removes the nested compaction rows: preserve compatible config and fail generation loudly on structural drift (Task 3).
- Transport failure or duplicate Save clicks: show failure honestly and suppress duplicate writes (Tasks 2 and 4).
- Shell reload or ordinary Restart: UI must not claim the new policy is active; generated values apply only in a fresh Host (Tasks 3–5).
- `auto: false`: numeric values remain staged but disabled, and manual `/compact` stays mounted (Tasks 3–4).

---

### Task 1: Shared compaction policy and persistence

**Files:**
- Modify: `plugins/src/settings.cjs`
- Modify: `plugins/src/settings.js`
- Test: `plugins/test/settings.test.js`

**Interfaces:**
- Produces: `DEFAULT_COMPACTION_SETTINGS`, `compactionSettings(env)`, `validateCompactionSettings(value)`, and `writeCompactionSettings(value, env)`.
- `compactionSettings(env)` returns a fresh `{ auto, thresholdRatio, headroomTokens, retainRatio }`, using defaults when the stored section is absent or invalid.
- `validateCompactionSettings(value)` returns a detached valid object or throws `TypeError` with an actionable message.
- `writeCompactionSettings(value, env)` validates, calls existing `writeSettings({ compaction: candidate }, env)`, and returns the candidate.

- [ ] **Step 1: Write failing persistence and validation tests**

Add cases for exact defaults, a full custom round trip, `auto: false`, preservation of unrelated settings, malformed stored sections, every invalid field type/range, `retainRatio >= thresholdRatio`, and rejection of unknown or missing fields.

- [ ] **Step 2: Run the tests and confirm the new cases fail**

Run: `node --test plugins/test/settings.test.js`
Expected: FAIL because the four compaction exports do not exist.

- [ ] **Step 3: Implement the four exports**

Keep the CommonJS implementation in `settings.cjs` and re-export it from `settings.js`. Validate the complete candidate, clone the default on reads, and leave existing provider/oncall behavior unchanged.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --test plugins/test/settings.test.js`
Expected: all existing and new tests PASS.

- [ ] **Step 5: Commit**

```bash
git add plugins/src/settings.cjs plugins/src/settings.js plugins/test/settings.test.js
git commit -m "Add persisted compaction policy settings"
```

### Task 2: Validated Host settings route

**Files:**
- Modify: `plugins/src/settings.js`
- Modify: `plugins/src/agent-session-import/protocol.js`
- Modify: `bundle/cordis.patch.yml`
- Create: `plugins/test/compaction-settings.test.js`
- Test: `plugins/test/agent-session-import-host.test.js`

**Interfaces:**
- Consumes: Task 1’s `compactionSettings`, `validateCompactionSettings`, and `writeCompactionSettings`.
- Produces: `createCompactionSettingsFetch({ env })`, `apply(ctx)`, and `inject = ['connection']`.
- Produces route: `GET` and `PUT /api/dsh-linux-settings/compaction`.
- Generalizes protocol parsing as `readJsonValue(request, limit)` while preserving existing `readJsonBody(request, limit)` selection-array behavior.

- [ ] **Step 1: Write failing route tests**

Cover GET defaults, PUT custom values, `auto: false`, preservation of unrelated settings, invalid JSON/content type, every rejected candidate, no write after rejection, unsupported methods, and registration disposal. Assert response status and JSON, not internal call counts.

- [ ] **Step 2: Run the route tests and confirm they fail**

Run: `node --test plugins/test/compaction-settings.test.js`
Expected: FAIL because `createCompactionSettingsFetch` and the route are absent.

- [ ] **Step 3: Implement generic JSON parsing and the route**

Extract the existing body reading into `readJsonValue`; keep `readJsonBody` as the selections validator. The route returns only the four policy values, maps validation failures to HTTP 400, keeps I/O failures as HTTP 500, and returns `{ saved: true, restartRequired: true, compaction }` after PUT.

Mount one row as `dsh-linux-compaction-settings` with plugin name `dsh-linux-plugins/settings`.

- [ ] **Step 4: Run route and existing import-host tests**

Run: `node --test plugins/test/compaction-settings.test.js plugins/test/agent-session-import-host.test.js`
Expected: PASS, including unchanged session-import body validation.

- [ ] **Step 5: Commit**

```bash
git add plugins/src/settings.js plugins/src/agent-session-import/protocol.js bundle/cordis.patch.yml plugins/test/compaction-settings.test.js
git commit -m "Expose compaction settings through the Host"
```

### Task 3: Apply the policy to every generated preset

**Files:**
- Modify: `bundle/scripts/gen-presets.mjs`
- Regenerate: `bundle/generated/presets.patch.yml`
- Test: `bundle/test/presets.test.js`

**Interfaces:**
- Consumes: `dsh-linux-plugins/settings.cjs.compactionSettings()` through generated `!!js` expressions.
- Produces: nested `auto`, `thresholdRatio`, `headroomTokens`, and `retainRatio` expressions for every generated preset.

- [ ] **Step 1: Write failing generator and composed-config tests**

For `standard`, `teamwork`, `review`, `debug`, `research`, and `oncall`, assert all four fields contain the shared `.compactionSettings()` expressions and `command-compact` remains mounted. In a composed `--dump-config`, evaluate expressions under a temporary HOME with custom compaction settings and assert the effective values. Assert unrelated upstream compaction config remains intact.

- [ ] **Step 2: Run the preset tests and confirm the new assertions fail**

Run: `node --test bundle/test/presets.test.js`
Expected: FAIL because headroom and settings-backed expressions are not yet generated.

- [ ] **Step 3: Update the generator and regenerate**

Move `SETTINGS` above `adapt()`. Inside the existing compaction adaptation, spread `basic.config` before adding the four expressions. Keep `withRow`’s fail-loud behavior for upstream structural changes.

Run: `node bundle/scripts/gen-presets.mjs runtime bundle/generated/presets.patch.yml`

- [ ] **Step 4: Run preset and generation tests**

Run: `node --test bundle/test/presets.test.js bundle/test/cursor.test.js`
Expected: PASS with no lost upstream rows or unrelated preset changes.

- [ ] **Step 5: Commit**

```bash
git add bundle/scripts/gen-presets.mjs bundle/generated/presets.patch.yml bundle/test/presets.test.js
git commit -m "Apply saved compaction policy to agent presets"
```

### Task 4: General Settings browser row

**Files:**
- Modify: `plugins/src/client.js`
- Modify: `plugins/package.json`
- Create: `plugins/test/compaction-client.test.js`
- Create: `test/e2e/compaction-settings.test.mjs`

**Interfaces:**
- Consumes: Task 2’s GET and PUT route.
- Produces: `createCompactionApi()` and a `CompactionSettingsRow` registered as `settings.general.group.display.item` with id `dsh-linux-compaction`.

- [ ] **Step 1: Write failing client tests**

Use the existing VM loader pattern. Assert slot registration and cleanup, initial GET, percentage-to-ratio conversion, staged editing, `auto: false` disabling numeric inputs, client-side retention validation, one PUT while Save is clicked twice, restart copy after success, and visible errors without a success claim after GET/PUT failure.

- [ ] **Step 2: Run the client tests and confirm they fail**

Run: `node --test plugins/test/compaction-client.test.js`
Expected: FAIL because the API and row are absent.

- [ ] **Step 3: Implement the row and API**

Reuse the shared Switch and Button primitives and existing General row spacing. Show integer percent inputs for trigger and retention and a positive-integer token input for headroom. Preserve values when automatic compaction is off. Use one Save changes action, disable it while loading/saving or invalid, and show the exact full-Host-replacement instruction after success. Register English and Chinese dictionaries and include the disposer in existing cleanup.

Add `@deepseek-ai/dsh-client-ui-settings-general` to `dsh.client.inject` only if the activation test shows it is needed.

- [ ] **Step 4: Run client tests**

Run: `node --test plugins/test/compaction-client.test.js plugins/test/document-copy-client.test.js plugins/test/agent-session-import-client.test.js`
Expected: PASS with existing client behavior unchanged.

- [ ] **Step 5: Add and run the real UI path**

In the new e2e file, open General Settings, edit and save the policy, inspect only the `compaction` section of the test HOME’s JSON, then start a fresh test Host and verify it loads with the saved policy. Include an invalid-retention control that never writes.

Run: `node --test --test-concurrency=1 --test-timeout=300000 test/e2e/compaction-settings.test.mjs`
Expected: PASS; no real user profile is touched.

- [ ] **Step 6: Commit**

```bash
git add plugins/src/client.js plugins/package.json plugins/test/compaction-client.test.js test/e2e/compaction-settings.test.mjs
git commit -m "Add automatic compaction settings UI"
```

### Task 5: Upgrade guardrails, documentation, and whole-branch verification

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-12-17-auto-compaction-settings-design.md`
- Create: `docs/superpowers/plans/2026-12-17-auto-compaction-settings.md`

- [ ] **Step 1: Document behavior and upstream-update ownership**

Document the Settings location, defaults, full-Host-restart requirement, and that per-model YAML overrides still win for numeric fields. State that generated presets must be regenerated on pin bumps and that local IDs are removed when upstream provides equivalent functionality.

- [ ] **Step 2: Verify generated output is reproducible**

Run the generator to a temporary file and compare it with `bundle/generated/presets.patch.yml`; run `npm run test:pipeline`. Expected: no diff and pipeline tests PASS.

- [ ] **Step 3: Run all focused checks together**

Run every settings, Host-route, client, and preset test plus the new e2e. Expected: all PASS with output inspected.

- [ ] **Step 4: Run the required full suite**

Run: `npm test`
Expected: PASS. If the unmodified-base dependency/setup failures persist, record their exact names and evidence separately from this branch’s focused green checks; do not claim a green full suite.

- [ ] **Step 5: Review the final diff and upstream collision surface**

Dispatch a fresh read-only reviewer for the complete branch. Require checks for settings races, secret leakage, validation gaps, misleading lifecycle copy, upstream structural drift, and accidental runtime/package-lock changes. Fix every Critical or Important finding and rerun the owning tests.

- [ ] **Step 6: Commit documentation and prepare the PR**

```bash
git add README.md docs/superpowers/specs/2026-12-17-auto-compaction-settings-design.md docs/superpowers/plans/2026-12-17-auto-compaction-settings.md
git commit -m "Document automatic compaction settings"
git diff --check origin/main...HEAD
git status --short
```

Open a dsh-linux PR with before/after evidence, the full test result, restart semantics, and the two-way rollback path. Do not include `runtime/node_modules`, `.cache`, or the upstream discussion draft in the commits.
