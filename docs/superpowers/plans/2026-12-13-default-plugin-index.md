# Default Curated Plugin Index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a useful Discover tab with a generated dsh-linux-curated index containing exact tested official packages and the reviewed agent-router plugin, while preserving user source ownership and explicit installation.

**Architecture:** The existing curated list drives candidate resolution and DSH preflight in the upgrade pipeline. A generator merges only compatible candidates with admitted version history and validates a stable format-1 JSON document. Upstream's optional market bundle supplies Discover; a small profile-aware plugin offers the stable source once and never re-adds it after removal.

**Tech Stack:** Node 24 built-ins, node:test, upstream `dsh-plugin-market-index`, existing DSH profile/bundle composition, existing Electron/CDP test harness.

**Spec:** `docs/superpowers/specs/2026-12-13-default-plugin-index-design.md`

## Global Constraints

- No new dependencies and no changes to upstream DSH packages.
- Production index URL: `https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json`.
- Initial third-party source is `dsh-agent-router` 0.1.0 from `gengwg/dsh-agent-router` commit `17351ce7e629f3c44b6034c9a6a24adaa9ebad82`; never use the unrelated unscoped npm package.
- Do not include `dsh-message-links` while its manifest excludes DSH 0.3.
- Never auto-install packages or approve dependency build scripts. Preserve custom sources and never re-add a removed default.
- Local tests use `DSH_LINUX_PLUGIN_INDEX_URL` with loopback; they must not require the production URL to be live.
- No commits, pushes, merges, npm publication, or external catalog publication unless the user explicitly asks.

## Review Focus

- The agent-router npm name belongs to another publisher: assert the exact Git repository/commit and install target (Tasks 1–2).
- A failed current candidate also exists in old index history: remove that candidate version rather than silently retaining it (Task 1).
- The user removes the default after a successful offer: later starts and upgrades make no `setIndexes` call (Task 3).
- State is malformed or the settings write fails: fail closed without adding/recording a successful offer; retry only unsuccessful offers (Task 3).
- The index host is unavailable: Discover alone fails; local tests prove listing through loopback without touching production or installed bundles (Task 4).

---

### Task 1: Curated source resolution and deterministic index generation

**Files:**
- Create: `pipeline/plugin-index.mjs`
- Create: `pipeline/test/plugin-index.test.mjs`
- Modify: `packaging/curated.json`

**Interfaces:**
- Produces: `curatedSource(entry, candidate) -> { name, version, spec, source, channel }`; `source` is format-1 npm/Git source and `channel` identifies the admitted npm registry or Git repository/path independently of version.
- Produces: `generatePluginIndex({ work, candidate, offered, npm, curated }) -> { path, plugins }`, using the pipeline's already-read `curated` admission (falling back to `packaging/curated.json` for unit callers), emitting `engines.dsh` from the registry, else the curated range, else the exact candidate for `match-dsh`, and reading any previous `packaging/plugin-index.json` under `work` and writing deterministic validated JSON.
- Consumes: `offered` is the pipeline's compatible-spec list; `npm(args, options)` is the existing vendored-npm runner.

- [ ] **Step 1: Write failing generator tests**

Cover npm and Git source resolution; the exact agent-router Git target; package name/version mismatches; deterministic output; historical retention for the same source channel; removal of unadmitted packages/sources; removal of a failed current candidate from old history; and refusal to add a current candidate absent from `offered`. Use fake `npm` metadata, not network.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test pipeline/test/plugin-index.test.mjs`
Expected: FAIL because `pipeline/plugin-index.mjs` does not exist.

- [ ] **Step 3: Add the reviewed agent-router admission**

Extend `packaging/curated.json` with package/version/source identity, repository, full commit, publish evidence, engine range, MIT license, publisher, and rationale. Keep Notion and Linear on `match-dsh`; do not add message-links.

- [ ] **Step 4: Implement source resolution and generation**

Dynamically load upstream `parseMarketIndex(value, indexUrl)` and `marketInstallTarget(name, version)` from `work/runtime/node_modules`, so the candidate runtime owns the format rules. Resolve exact specs, validate npm-returned identity and publish time, merge only admitted history plus offered candidates, order plugins by the curated list and versions deterministically, and omit icons. Local `entry.path` compatibility fixtures may be checked by the pipeline but are never publishable index sources.

- [ ] **Step 5: Run the focused tests**

Run: `node --test pipeline/test/plugin-index.test.mjs`
Expected: PASS, including an assertion that agent-router installs from the full gengwg commit and not `dsh-agent-router@0.1.0`.

### Task 2: Pipeline admission, identity checks, and initial index

**Files:**
- Modify: `pipeline/upgrade.mjs:251-274,310-314`
- Modify: `pipeline/test/compat.test.mjs`
- Modify: `pipeline/test/pipeline.test.mjs`
- Create: `packaging/plugin-index.json`

**Interfaces:**
- Consumes: Task 1 `curatedSource` and `generatePluginIndex`.
- Produces: `DSH_LINUX_COMPAT_NAME` and `DSH_LINUX_COMPAT_VERSION` for the existing compatibility test; `report.pluginIndex` summarizes generated entries; `--apply` alone copies the generated index to the checkout.

- [ ] **Step 1: Write failing pipeline and installed-identity tests**

Assert that expected package name/version are checked after a curated install, incompatible candidates do not enter an index, and apply copies only the normal pin files plus `packaging/plugin-index.json`. Retain the known-incompatible control and error-versus-incompatible distinction.

- [ ] **Step 2: Run focused tests and verify the new assertions fail**

Run: `node --test pipeline/test/compat.test.mjs pipeline/test/pipeline.test.mjs`
Expected: the new identity/index assertions fail on the current pipeline.

- [ ] **Step 3: Integrate generation into the upgrade pipeline**

Replace ad hoc spec construction with `curatedSource`, pass expected identity into the compatibility test, generate after all curated checks, and copy the generated document only in the existing `--apply` block. Stop the run on generation or validation failure.

- [ ] **Step 4: Generate the initial index through the real admission path**

Run: `node pipeline/upgrade.mjs --candidate 0.3.0-rc.1 --force --only-compat --apply`
This compat-only apply is accepted only when the candidate is the current pin; any other candidate is refused before scratch installation. Expected: official packages and the exact agent-router Git candidate install through DSH preflight; `packaging/plugin-index.json` is created and no incompatible/unexamined version is listed.

- [ ] **Step 5: Re-run focused tests and inspect the generated document**

Run: `node --test pipeline/test/plugin-index.test.mjs pipeline/test/compat.test.mjs pipeline/test/pipeline.test.mjs`
Expected: PASS. Parse the checked-in index with upstream `parseMarketIndex` and inspect all three install sources.

### Task 3: Default market bundle and one-shot source seeding

**Files:**
- Create: `plugins/src/plugin-market-default.js`
- Create: `plugins/test/plugin-market-default.test.js`
- Modify: `plugins/package.json`
- Modify: `bundle/cordis.patch.yml`
- Modify: `shell/src/profile.js:8-12`
- Modify: `shell/test/profile.test.js`
- Create: `bundle/test/plugin-market-default.test.js`

**Interfaces:**
- Produces: `DEFAULT_PLUGIN_INDEX_URL`; `pluginIndexUrl(env)` honoring the development override; `offerDefaultPluginIndex({ market, profileDir, env, logger })` performing the one-shot offer.
- Produces: DSH row `dsh-linux-plugin-market-default` using package export `./plugin-market-default`, with `inject = ['pluginMarket', 'profileContext']`.
- Consumes: `market.listIndexes()` and `market.setIndexes(urls)`; `profileContext.dir` for the atomic mode-0600 offered-state record.

- [ ] **Step 1: Write failing seeding and profile tests**

Cover first offer, existing-source idempotence, custom-source preservation, no list/write after the offer record exists, no re-add after user removal, malformed-state fail-closed behavior, settings failure without a success record, and retry after an unsuccessful offer. Extend profile tests to prove the market bundle is offered once and disabling it sticks.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `node --test plugins/test/plugin-market-default.test.js shell/test/profile.test.js`
Expected: FAIL because the seeding module and market default are missing.

- [ ] **Step 3: Implement the one-shot offer and bundle wiring**

Read the profile-local record without reinterpreting malformed data, append the stable URL only when absent, write state atomically only after success or an already-configured source, and catch/log failures without breaking the composition. Add the package export and DSH row, and append the upstream market bundle to `DEFAULT_BUNDLES`.

- [ ] **Step 4: Add a real composition check**

Assert `dsh --dump-config` contains an enabled `dsh-linux-plugin-market-default` row when the market bundle is selected and emits no missing-row patch warning. Keep the default market row upstream-owned.

- [ ] **Step 5: Run focused unit and composition tests**

Run: `node --test plugins/test/plugin-market-default.test.js shell/test/profile.test.js bundle/test/plugin-market-default.test.js bundle/test/session-nav.test.js`
Expected: PASS with no duplicate source or missing-row warning.

### Task 4: Discover end-to-end coverage and user documentation

**Files:**
- Create: `test/support/plugin-market.mjs`
- Modify: `test/e2e/app.test.mjs`
- Modify: `README.md:50,66-68,111-120`

**Interfaces:**
- Produces: a loopback static-index server serving a minimal valid format-1 fixture with bounded requests and no external network dependency.
- Consumes: Task 3's `DSH_LINUX_PLUGIN_INDEX_URL` override and default source persistence.

- [ ] **Step 1: Add the failing desktop scenario**

Start the loopback index and real app with the market bundle selected. Open Plugins → Discover, assert the fixture title and source appear, open and cancel the install confirmation, and assert the profile gained no dependency. Restart and assert the previously offered source is not duplicated.

- [ ] **Step 2: Run only the new scenario and verify it fails**

Run: `node --test --test-name-pattern="plugin index" --test-timeout=300000 test/e2e/app.test.mjs`
Expected: FAIL because Discover has no default source yet in the uninstalled development runtime.

- [ ] **Step 3: Synchronize the local runtime and implement the fixture**

Run `./scripts/dev-install.sh`, then add the bounded loopback server and scenario using existing CDP helpers. Do not confirm installation or call the production URL.

- [ ] **Step 4: Document the behavior**

Describe DSH Linux Curated as community curation, list admission/source rules, explain that removal from the index does not uninstall packages, document Manage index sources removal and persistent opt-out, and update the upgrade pipeline and optional-add-ons sections. Keep the safety wording explicit that curation is not a security audit.

- [ ] **Step 5: Run the narrow feedback loop**

Run: `node --test --test-name-pattern="plugin index" --test-timeout=300000 test/e2e/app.test.mjs`
Expected: PASS; one fixture listing and one cancelled confirmation, no package installation or duplicate source after restart.

- [ ] **Step 6: Run the complete verification and review the final diff**

Run: `npm test`
Expected: PASS with no skipped relevant checks. Inspect `git diff --check`, the complete diff, and the generated index. Report any test that could not run instead of claiming success.
