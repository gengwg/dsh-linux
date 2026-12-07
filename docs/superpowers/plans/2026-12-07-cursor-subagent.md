# Cursor Subagent and Account Status Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let DSH for Linux users opt into read-only Cursor ACP delegation and manage that connection from a native Agent accounts window.

**Architecture:** The pinned DSH runtime supplies the generic ACP subagent backend. The dsh-linux bundle registers a Cursor provider and generated presets expose `subagent_cursor`; the Electron shell owns executable discovery, opt-in settings, status, the native window and a bounded ACP smoke test.

**Tech Stack:** Node.js ESM/CommonJS, Electron BrowserWindow/IPC, DSH Cordis YAML, `@deepseek-ai/dsh-subagent-acp`, `@agentclientprotocol/sdk`, Node test runner, CDP end-to-end tests.

**Spec:** `docs/superpowers/specs/2026-12-07-cursor-subagent-design.md`

## Global Constraints

- Pin `@deepseek-ai/dsh-subagent-acp` to `0.2.2-rc.5` in `dsh-linux-bundle`'s dependency closure; add no other runtime dependency.
- Launch Cursor through a Cursor-specific ACP adapter that runs `cursor-agent --mode ask --disable-project-configs acp` and explicitly calls `session/set_mode` to Ask, with ACP permission policy `reject` and no write/execute auto-approval.
- Run the adapter under DSH's pinned `process.execPath`; use a temporary permission-only config with an empty allowlist and Shell/Write denies, close failed sessions, track verified Ask sessions, reject non-Ask updates and custom extensions, and tell the model to use Cursor only for research/review.
- Keep the ACP package pin synchronized in the upgrade pipeline and allow opt-out even when Cursor is signed out.
- Delegation is opt-in: only `settings.json` value `cursorDelegation: true` enables it; missing, false and invalid values disable it.
- Never read Cursor credential files or tokens, scrape private usage endpoints, or claim that DSH Linux's sandbox confines Cursor.
- Keep the official DSH web app unchanged. Use a sandboxed, context-isolated native BrowserWindow with no Node integration.
- Do not edit `bundle/generated/presets.patch.yml` directly; regenerate it from upstream.
- Do not commit, push, release or install over the running app.

## Review Focus

- Existing authenticated users with no setting must not expose the Cursor tool or spawn Cursor: Tasks 1 and 2 test disabled composition and host environment behavior.
- Persisted Cursor execution settings must not silently turn this into write access: Tasks 1 and 3 pin `--mode ask`, verify the reported mode where available and reject every permission request.
- Missing, old, malformed or timed-out CLI responses must produce bounded UI errors rather than crashing or hanging startup: Tasks 2 and 3 include these fixtures.
- IPC calls from another window/frame and arbitrary external URLs must be refused: Task 4 checks sender ownership and exposes only a fixed usage URL.
- A hung, crashing or noncompliant ACP child must be killed and its temporary directory removed without leaking unbounded output: Task 3 exercises timeout and cleanup.

---

### Task 1: Cursor Host Provider and Generated Delegation Tool

**Files:**
- Modify: `runtime/package.json`
- Modify: `runtime/package-lock.json`
- Modify: `bundle/cordis.patch.yml`
- Modify: `bundle/scripts/gen-presets.mjs`
- Generate: `bundle/generated/presets.patch.yml`
- Create: `bundle/test/cursor.test.js`

**Interfaces:**
- Consumes: Existing Host `subagents` and `subprocess` services and each preset's `delegation` group.
- Produces: Host provider `cursor`; model tool `subagent_cursor`.

- [ ] **Step 1: Write failing composition tests**

Create `bundle/test/cursor.test.js`. Generate presets into a temporary file with `bundle/scripts/gen-presets.mjs`, parse both YAML files using the runtime's `yaml` package, and assert:

- Host row `subagent-cursor` uses `@deepseek-ai/dsh-subagent-acp`, `providerName: cursor`, command `process.execPath`, the resolved `dsh-linux-plugins/cursor-ask-acp` path and shell Cursor path as its two arguments, `permission: reject`, `env: {}`, and a disabled expression that is true when the environment variable is empty. The adapter explicitly selects Ask mode before forwarding prompts.
- Build, Review and Debug each have exactly one `tool-subagent-cursor` row in `delegation.config`, with `provider: cursor`, `toolName: subagent_cursor`, and no `modelSelection` or `modelDiscovery` fields.
- On-call has no `tool-subagent-cursor` row.

- [ ] **Step 2: Verify the composition test fails**

Run: `node --test bundle/test/cursor.test.js`
Expected: FAIL because the provider and tool rows do not exist.

- [ ] **Step 3: Implement the provider and generator changes**

Add the exact runtime pin and run `npm install --ignore-scripts --no-audit --no-fund` in `runtime/` to install it and update the lockfile. Insert the Host row in `bundle/cordis.patch.yml`.

In `gen-presets.mjs`, add a `cursor` option to `adapt(config, options)`, defaulting to false. When true, find the existing `delegation` row and append the Cursor tool to its `config`. Set it only for Build, Review and Debug. Regenerate `bundle/generated/presets.patch.yml` and copy changed bundle files into the installed runtime copy without deleting other files.

- [ ] **Step 4: Verify composition tests pass**

Run: `node --test bundle/test/cursor.test.js`
Expected: PASS, including On-call exclusion.

### Task 2: Cursor Discovery, Status and Opt-in Host Wiring

**Files:**
- Create: `shell/src/cursor.js`
- Create: `shell/test/cursor.test.js`
- Create: `test/support/fake-cursor-agent.cjs`
- Modify: `test/e2e/app.test.mjs`
- Modify: `shell/src/main.js`

**Interfaces:**
- Consumes: `hostEnv()` and `userPath()` from `shell/src/host.js`; `settingsModule.readSettings(env)` in `main.js`; Task 1's provider and tool.
- Produces:
  - `findCursorAgent(env = process.env): string | undefined`
  - `cursorHostEnv(env, enabled): { DSH_LINUX_CURSOR_AGENT: string }`
  - `readCursorStatus({ env, enabled, run? }): Promise<{ found: boolean, enabled: boolean, authenticated: boolean | null, message: string }>`
  - `CURSOR_USAGE_URL === 'https://cursor.com/dashboard/spending'`
  - Fake Cursor CLI log driven by `FAKE_CURSOR_LOG`.

- [ ] **Step 1: Write failing discovery and status tests**

Use temporary PATH directories and injected process runners to cover:

- No binary returns `found: false` without spawning anything.
- An executable in `~/.local/bin` is found even when the desktop PATH omits it.
- Absent/false/invalid settings produce `DSH_LINUX_CURSOR_AGENT: ''`, even if the parent environment already contains a path.
- Enabled plus found returns the absolute executable; enabled plus missing returns an empty value.
- Valid JSON status maps only `isAuthenticated` to `authenticated`; no token fields or `userInfo` leave the helper.
- Signed-out JSON, nonzero exit, malformed JSON and timeout return bounded messages with `authenticated: false` or `null` as appropriate.

- [ ] **Step 2: Verify the helper tests fail**

Run: `node --test shell/test/cursor.test.js`
Expected: FAIL because `shell/src/cursor.js` does not exist.

- [ ] **Step 3: Implement discovery, status and Host wiring**

Implement the signatures above. Search `userPath(env.PATH, home)` with executable access checks, use a 5-second status timeout and a small output cap, and bound errors to 200 printable characters. Do not shell-quote or invoke a shell.

In `main.js`, always overlay `cursorHostEnv(env, settingsModule.readSettings(env).cursorDelegation === true)` into the Host environment so an inherited override cannot bypass the opt-in setting.

- [ ] **Step 4: Verify helper and existing Host tests pass**

Run: `node --test shell/test/cursor.test.js shell/test/host.test.js shell/test/profile.test.js`
Expected: PASS.

- [ ] **Step 5: Add a fake Cursor CLI and prove real DSH delegation**

Create `test/support/fake-cursor-agent.cjs` with a portable `#!/usr/bin/env node` shebang. It must answer `status --format json` with `{"isAuthenticated":true,"userInfo":{}}` and log argv and JSON-RPC messages when `FAKE_CURSOR_LOG` is set. For `--mode ask --disable-project-configs acp`, answer initialize and `session/new` with Agent as the initial mode, then honor the adapter's `session/set_mode` to Ask. For a prompt containing `TRIGGER_PERMISSION`, send a permission request with allow and reject options, record DSH's response, then return `CURSOR-ACP-CANARY` only if the outcome is cancelled or a reject option was selected; otherwise return ordinary assistant text and `stopReason: 'end_turn'`.

Add one app end-to-end test whose fake main model calls `subagent_cursor` with a `TRIGGER_PERMISSION` task, waits for the child, and finishes after receiving the canary. Put the fake executable first on PATH and set `cursorDelegation: true`. Assert the final answer, the exact `--mode ask --disable-project-configs acp` argv, the Ask `session/set_mode` call, the prompt received by the fake child, and the recorded rejected permission outcome.

Run: `node --test --test-name-pattern="Cursor delegation" test/e2e/app.test.mjs`
Expected: PASS, not SKIP.

### Task 3: Bounded Ask-Mode ACP Smoke Test

**Files:**
- Create: `shell/src/cursor-smoke.js`
- Create: `shell/test/cursor-smoke.test.js`
- Create: `plugins/src/cursor-ask-acp.cjs`
- Modify: `plugins/package.json`
- Modify: `test/support/fake-cursor-agent.cjs`

**Interfaces:**
- Consumes: Cursor path and fake CLI from Task 2, and the runtime's `@agentclientprotocol/sdk`.
- Produces: `smokeTestCursor({ runtimeDir, executable, env, timeoutMs?, nodeExecutable? }): Promise<{ text: string, mode: string, rejectedPermissions: number }>`; rejects with a bounded `Error` on failure.

- [ ] **Step 1: Write failing smoke-test cases**

Use the real helper with the fake executable, not a mocked ACP connection. Cover successful `CURSOR_OK`, exact Ask-mode argv and session mode, permission rejection, malformed ACP output, child exit and timeout. Extend the fake CLI with a prompt-triggered `session/request_permission` path and a hang path. Assert timeout kills the child and removes its temporary working directory.

- [ ] **Step 2: Verify smoke tests fail**

Run: `node --test shell/test/cursor-smoke.test.js`
Expected: FAIL because the smoke helper does not exist.

- [ ] **Step 3: Implement the ACP workflow**

Resolve the SDK through `createRequire(join(runtimeDir, 'package.json'))` and import its exported `ClientSideConnection` and `ndJsonStream`. Spawn the Cursor-specific adapter without a shell and with Electron variables removed; the adapter resolves the same SDK through `@deepseek-ai/dsh-subagent-acp`, calls `session/set_mode` to Ask, and forwards permission requests unchanged. Initialize with `PROTOCOL_VERSION` and client info, create a temporary session with `mcpServers: []`, require `modes.currentModeId` to be `ask` when reported, and prompt for exactly `CURSOR_OK` with no tools.

Collect only assistant text chunks up to a small cap. Increment `rejectedPermissions` and return `{ outcome: { outcome: 'cancelled' } }` for every permission request. Bound the entire operation, end stdin and terminate the child on settlement or error, and remove the temporary directory in `finally`.

- [ ] **Step 4: Verify smoke and fake-delegation tests pass**

Run: `node --test shell/test/cursor-smoke.test.js` and the Task 2 app test.
Expected: PASS.

### Task 4: Native Agent Accounts Window and Product Verification

**Files:**
- Create: `shell/src/agent-accounts.js`
- Create: `shell/src/preload-agent-accounts.cjs`
- Create: `shell/ui/agent-accounts.html`
- Create: `shell/ui/agent-accounts.js`
- Create: `test/support/agent-accounts-window.mjs`
- Modify: `test/support/cdp.mjs`
- Modify: `shell/src/main.js`
- Modify: `test/e2e/app.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 2 status/settings and Task 3 `smokeTestCursor`; existing restart coordinator and locked-down BrowserWindow patterns.
- Produces: `openAgentAccounts(options)` and renderer bridge `window.dshAgentAccounts.{state,setEnabled,test,openUsage}`.

- [ ] **Step 1: Write failing native-window end-to-end coverage**

Create an Electron fixture that opens the real accounts window plus an untrusted second window with the same preload, using the fake Cursor CLI and temporary settings. Add an explicit `dev` option to the test `launchApp` helper so checkout fixtures still use `--no-sandbox` while installed-package tests retain Chromium's sandbox. Through CDP assert:

- Signed-in status appears and delegation starts unchecked with an absent setting.
- Enabling writes `cursorDelegation: true` and invokes the supplied restart callback once; disabling restores false.
- Test delegation displays success and the fake child receives `--mode ask acp`.
- Open usage invokes the injected opener with exactly `CURSOR_USAGE_URL`.
- Another window/frame cannot invoke the privileged IPC handlers.

- [ ] **Step 2: Verify the native-window test fails**

Run: `node --test --test-name-pattern="Agent accounts" test/e2e/app.test.mjs`
Expected: FAIL because the window does not exist.

- [ ] **Step 3: Implement the window and menu integration**

`openAgentAccounts(options)` owns one singleton window, its locked-down IPC handlers and cleanup. Reuse the setup theme and CSS. The UI contains Cursor found/authentication status, an initially-off checkbox, a read-only Test delegation button, and Open Cursor usage. Disable actions while status or a test is in flight and show bounded results.

Only the window's own `file://` frame may call IPC. `setEnabled` accepts a strict boolean and persists it; enabling requires a found, authenticated CLI. The supplied callback performs the existing coordinated Host restart. `openUsage` takes no URL argument and opens only `CURSOR_USAGE_URL`.

Add **Agent accounts…** to the application DSH menu and tray. Reuse one restart helper for this window and the existing keys/connectors flow so running-session behavior stays consistent.

- [ ] **Step 4: Verify the window and focused suites pass**

Run: `node --test --test-name-pattern="Agent accounts|Cursor delegation" test/e2e/app.test.mjs && npm run test:unit`
Expected: PASS, with no skipped new tests.

- [ ] **Step 5: Document and run the complete feedback loops**

Document the opt-in flow, Ask-mode/read-only limit, existing CLI login requirement, usage link and sandbox boundary in `README.md`.

Run `npm test` and inspect the summary. Then run one real `smokeTestCursor` against the installed authenticated Cursor CLI and record its version and result separately from fake-agent tests. Do not run the real test if authentication is unavailable; report that limitation instead.

- [ ] **Step 6: Review the final diff**

Inspect `git diff --check`, the complete diff, generated preset changes and runtime lockfile changes. Confirm no account data, credentials, private screenshot content or unrelated files entered the public repository, and that the active DSH profile was not modified.
