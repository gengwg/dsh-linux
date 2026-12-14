# Claude in Chrome MCP Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an experimental, default-off dsh-linux integration that exposes Claude in Chrome's 20 browser tools through DSH with safe per-call policy.

**Architecture:** The shell discovers the user's Claude CLI and gates an MCP row with `DSH_LINUX_CLAUDE_CHROME`. DSH starts `claude --claude-in-chrome-mcp`; the existing connector approval plugin evaluates browser calls before execution, including nested batches, while a real-browser gate determines whether site permission works without DSH elicitation support.

**Tech Stack:** Node.js built-in modules, DSH `@deepseek-ai/dsh-mcp-client`, Cordis YAML patches, Node `node:test`, existing headless MCP fixtures.

**Spec:** `docs/superpowers/specs/2026-12-13-claude-chrome-mcp-design.md`

## Global Constraints

- Tested transport: Claude Code 2.1.346 with `claude --claude-in-chrome-mcp`; do not substitute `claude --chrome mcp serve`.
- Default `claudeChrome` to `false`; no MCP process without explicit opt-in and a discovered absolute CLI path.
- Add no package dependencies and vendor no Claude binary or credentials.
- Deny `javascript_tool` by default, including nested batches. `chromeJavascript: true` changes it only to `ask`.
- Set `reconnect.enabled: false`; never automatically retry a rejected browser action on a new MCP Session.
- Unknown tools default to `ask`; denial must occur before any MCP call.
- Support one active DSH Session initially; do not claim multi-Session tab isolation.
- Do not edit generated runtime copies; run `scripts/dev-install.sh` to refresh them.
- Do not commit, push, or open a PR until the user explicitly asks.
- If fresh-origin navigation requires unsupported DSH elicitation, stop and return to the user rather than claiming success or silently switching products.

## Review Focus

1. A batch hiding JavaScript or a write among reads must not execute any part of the batch. Pinned in Tasks 3 and 4.
2. `clear`, `createIfEmpty`, and screenshot disk writes must not slip through read-only rules. Pinned in Task 3.
3. Disabled enablement, missing CLI, non-executable or relative CLI paths, inherited environment values, and preserved hosts with stale settings must fail closed. Pinned in Tasks 1, 2, and 5.
4. Unknown future tools and malformed batches must ask rather than bypass policy. Guard-specific denial reasons and a disabled-provider fail-closed control prove the boundary. Pinned in Tasks 3 and 4.
5. A fresh origin that triggers Claude site permission must not hang or be reported as working without evidence. Pinned in Task 6.

---

### Task 1: Shell discovery and opt-in

**Files:**
- Create: `shell/src/claude-chrome.js`
- Create: `shell/test/claude-chrome.test.js`
- Modify: `shell/src/main.js:21,310-328`

**Interfaces:**
- Consumes: existing `userPath(env.PATH, home)` from `shell/src/host.js` and `settings.claudeChrome` read by `launchHost`.
- Produces: `findClaudeChrome(env = process.env): string | undefined` and `claudeChromeHostEnv(env, enabled): { DSH_LINUX_CLAUDE_CHROME: string }`.

- [ ] **Step 1: Write failing discovery tests**

Create a temporary `$HOME/.local/bin/claude` fixture and assert:

```js
assert.equal(findClaudeChrome(f.env), f.executable)
assert.deepEqual(claudeChromeHostEnv(f.env, true), { DSH_LINUX_CLAUDE_CHROME: f.executable })
for (const enabled of [false, undefined, null, 0, 1, 'true', {}, []]) {
  assert.deepEqual(claudeChromeHostEnv({ ...f.env, DSH_LINUX_CLAUDE_CHROME: '/inherited' }, enabled), { DSH_LINUX_CLAUDE_CHROME: '' })
}
assert.deepEqual(claudeChromeHostEnv({ ...f.env, PATH: '/does-not-exist', HOME: '/does-not-exist' }, true), { DSH_LINUX_CLAUDE_CHROME: '' })
```

Add a non-executable file case and require an empty environment value.
Add a relative `PATH=bin` case containing an otherwise valid `bin/claude` and
require `undefined`, proving discovery cannot return a relative command.

- [ ] **Step 2: Run the tests and verify the module is missing**

Run: `node --test shell/test/claude-chrome.test.js`
Expected: FAIL with `Cannot find module '../src/claude-chrome.js'`.

- [ ] **Step 3: Implement discovery and host handoff**

Implement the two interfaces using the same `accessSync(X_OK)` and `statSync().isFile()` checks as `findCursorAgent`, but skip relative PATH directories with `isAbsolute`. In `main.js`, import `claudeChromeHostEnv` and merge it into `extra` in `launchHost` with `settings.claudeChrome === true`. Add `claudeChrome: extra.DSH_LINUX_CLAUDE_CHROME` to the host identity so changing the setting or path marks the preserved host stale. Do not read Claude configuration or credentials.

- [ ] **Step 4: Run the focused tests**

Run: `node --test shell/test/claude-chrome.test.js shell/test/cursor.test.js`
Expected: all tests PASS.

- [ ] **Step 5: Review the task diff without committing**

Run: `git diff --check && git diff -- shell/src/claude-chrome.js shell/test/claude-chrome.test.js shell/src/main.js`
Expected: no whitespace errors; only the discovery and handoff changes are present. Leave the diff uncommitted.

---

### Task 2: Lifecycle-owned MCP startup

**Files:**
- Modify: `plugins/src/connector-approvals.js`
- Create: `bundle/test/claude-chrome.test.js`

**Interfaces:**
- Consumes: `DSH_LINUX_CLAUDE_CHROME` from Task 1 and installed `@deepseek-ai/dsh-mcp-client`.
- Produces: MCP server `dsh-claude-chrome` and public tool prefix `mcp__dsh-claude-chrome__`.

- [ ] **Step 1: Write the failing composition test**

Assert that no top-level `mcp-claude-in-chrome` row exists, and that `connector-approvals.js` contains the lifecycle-owned startup with:

```js
assert.equal(inserted.find((row) => row.id === 'mcp-claude-in-chrome'), undefined)
assert.match(source, /const command = process\.env\.DSH_LINUX_CLAUDE_CHROME/)
assert.match(source, /ctx\.plugin\(McpClient/)
assert.match(source, /serverName: CHROME_SERVER/)
assert.match(source, /args: \['--claude-in-chrome-mcp'\]/)
assert.match(source, /startupTimeoutMs: 15000/)
assert.match(source, /toolCallTimeoutMs: 120000/)
assert.match(source, /failOnStartupError: true/)
assert.match(source, /toolLoading: 'eager'/)
assert.match(source, /reconnect: \{ enabled: false \}/)
```

- [ ] **Step 2: Run the test and verify lifecycle startup is absent**

Run: `node --test bundle/test/claude-chrome.test.js`
Expected: FAIL because the lifecycle-owned startup is missing.

- [ ] **Step 3: Start the MCP child inside connector approvals**

Implement `ctx.plugin(McpClient, ...)` in `connector-approvals.apply`, gated on `process.env.DSH_LINUX_CLAUDE_CHROME`, with the exact configuration from Step 1 and `reconnect.enabled: false`. Do not add environment credentials or a top-level MCP row.

- [ ] **Step 4: Run composition and existing bundle tests**

Run: `node --test bundle/test/*.test.js`
Expected: all tests PASS.

- [ ] **Step 5: Review the task diff without committing**

Run: `git diff --check && git diff -- plugins/src/connector-approvals.js bundle/test/claude-chrome.test.js`
Expected: no whitespace errors and only the lifecycle-owned MCP addition. Leave uncommitted.

---

### Task 3: Browser approval policy

**Files:**
- Modify: `plugins/src/connector-approvals.js`
- Modify: `plugins/test/connector-approvals.test.js`

**Interfaces:**
- Consumes: Task 2's `mcp__dsh-claude-chrome__<tool>` names and execution arguments.
- Produces: `decide(exec, config)` results `pass`, `ask`, and `deny`; `chromeJavascript` defaults to `false` in `Config`.

- [ ] **Step 1: Add failing policy tests**

Add a helper `chrome(tool, arguments = {})` returning `{ name: 'mcp__dsh-claude-chrome__' + tool, arguments }`. Cover:

- Pass: `read_page`, `find`, `get_page_text`, `list_connected_browsers`, plain `tabs_context_mcp`, console/network reads with `clear !== true`, and in-memory `computer` screenshots.
- Ask: every other tool; `createIfEmpty: true`; `clear: true`; screenshots with any truthy `save_to_disk`; unknown future tools; malformed batches.
- Deny: `javascript_tool`, batches containing it at any tested nesting depth, and lookalike server names never receiving Chrome rules.
- Guard reason: exact `Claude in Chrome JavaScript is disabled by dsh-linux policy` for direct and batched JavaScript.
- Config: `chromeJavascript: true` changes JavaScript to `ask`, never `pass`.
- Batch: any nested denial wins; otherwise any nested ask wins; only all-read batches pass.

Update the `apply` test context with `tools.guard` and assert denied JavaScript returns that exact guard reason without calling `next()`.

- [ ] **Step 2: Run the tests and verify missing behavior**

Run: `node --test plugins/test/connector-approvals.test.js`
Expected: FAIL because JavaScript is not denied and the new read/ask cases are not classified.

- [ ] **Step 3: Implement the exact evaluator**

In `connector-approvals.js`:

- Add `export const inject = ['tools']` and `chromeJavascript: z.boolean().default(false)`.
- Select the Chrome evaluator only through `matchesServer(exec.name, 'dsh-claude-chrome')`.
- Implement the table in the spec, using `exec.arguments` for `clear`, `createIfEmpty`, `save_to_disk`, and batch recursion.
- Evaluate nested `{ name, input }` actions as Chrome calls. Any denial wins, then any ask, then pass only when all actions pass. Unknown or malformed batch shapes ask.
- Register `ctx.tools.guard` for `deny` reasons and keep the existing pre-execute path for `ask`. Preserve every non-Chrome decision unchanged.
- Use the exact JavaScript denial reason from the design for direct and batched JavaScript.

- [ ] **Step 4: Run focused and full plugin tests**

Run: `npm --prefix plugins test`
Expected: all tests PASS.

- [ ] **Step 5: Review the task diff without committing**

Run: `git diff --check && git diff -- plugins/src/connector-approvals.js plugins/test/connector-approvals.test.js`
Expected: no whitespace errors and no unrelated policy changes. Leave uncommitted.

---

### Task 4: End-to-end denial proof with an MCP fixture

**Files:**
- Create: `test/support/claude-chrome-mcp-fixture.mjs` with executable mode `0755`
- Modify: `test/e2e/headless.test.mjs`

**Interfaces:**
- Consumes: Task 2's lifecycle-owned MCP startup and Task 3's policy.
- Produces: a fixture log proving which calls reached the MCP server.

- [ ] **Step 1: Add a failing end-to-end test**

Add `test('Claude in Chrome: reads run, JavaScript and JavaScript batches never reach the server', ...)` referencing `test/support/claude-chrome-mcp-fixture.mjs` and `DSH_LINUX_CLAUDE_CHROME` as the command. Use schema-valid inputs:

```js
const read = { tabId: 1 }
const javascript = { action: 'javascript_exec', text: 'document.title = "MUTATED"', tabId: 1 }
const batch = { actions: [
  { name: 'read_page', input: read },
  { name: 'javascript_tool', input: javascript },
] }
```

Script `read_page`, direct `javascript_tool`, then `browser_batch`. Require the model to receive `PAGE-CANARY` and the exact denial reason `Claude in Chrome JavaScript is disabled by dsh-linux policy` for both attempts. Set `CLAUDE_CHROME_FIXTURE_LOG` inside the throwaway home.

Add a control with `dsh-linux-connector-approvals` disabled. The MCP row must stay inactive and no calls may reach the fixture, proving registration fails closed when the approval provider is unavailable.

- [ ] **Step 2: Run the test before adding the fixture**

Run: `node --test --test-concurrency=1 --test-name-pattern='Claude in Chrome' test/e2e/headless.test.mjs`
Expected: FAIL because the fixture command cannot start.

- [ ] **Step 3: Implement the 20-tool stdio fixture**

Return serverInfo `Claude in Chrome 1.0.0` and all 20 discovered tool names with faithful required schemas. Require numeric `tabId`, `action: 'javascript_exec'`, and batch `{ name, input }` items; reject invalid inputs explicitly so the test cannot pass through schema failure. Return `PAGE-CANARY` for reads, append every `tools/call` to `CLAUDE_CHROME_FIXTURE_LOG`, and keep stdout protocol-only. Mark the file executable.

- [ ] **Step 4: Refresh the runtime and verify the integration**

Run:

```bash
./scripts/dev-install.sh
node --test --test-concurrency=1 --test-name-pattern='Claude in Chrome' test/e2e/headless.test.mjs
```

Expected: PASS; the model receives all 20 tools, `PAGE-CANARY` and both exact denial reasons reach it, the guarded log contains `read_page` only, and the disabled-provider control has no tool calls or process-start marker.

- [ ] **Step 5: Review the task diff without committing**

Run: `git diff --check && git diff -- test/e2e/headless.test.mjs test/support/claude-chrome-mcp-fixture.mjs`
Expected: no whitespace errors. Leave uncommitted.

---

### Task 5: Real shell launch and host-replacement coverage

**Files:**
- Modify: `test/e2e/app.test.mjs`

**Interfaces:**
- Consumes: Task 1's shell discovery and identity, Task 2's lifecycle-owned MCP startup, and Task 4's executable fixture.
- Produces: launch-level proof that the setting reaches the MCP process and changing it replaces the preserved host identity.

- [ ] **Step 1: Add the launch-level regression test**

Add `test('app: Claude Chrome opt-in wires the CLI and replacing the setting replaces the host', ...)`. Place an executable copy of Task 4's fixture at `$HOME/.local/bin/claude`, start with `{ setupDone: true, claudeChrome: true }`, and launch the real app through `launchApp`. Script a `read_page` so the first model request and fixture log prove the shell—not a direct test environment override—started the MCP server.

Include disabled and inherited-environment controls: with `claudeChrome` absent or false and `DSH_LINUX_CLAUDE_CHROME` inherited, no Chrome tools may reach the model and no fixture process may start.

- [ ] **Step 2: Verify identity replacement**

Read `.local/state/dsh-linux/host/lock/owner.json` after the enabled launch and require its identity to contain the absolute fixture path. Change the setting to false, relaunch through the existing recovery path, and require a different supervisor identity/start time with `claudeChrome` empty. Clean up both app and host processes.

- [ ] **Step 3: Run the launch-level test**

Run: `node --test --test-concurrency=1 --test-name-pattern='Claude Chrome opt-in' test/e2e/app.test.mjs`
Expected: PASS for enabled discovery, disabled/inherited controls, and identity replacement. If the enabled launch reuses the old identity, fix Task 1 rather than weakening the assertion.

- [ ] **Step 4: Review the task diff without committing**

Run: `git diff --check && git diff -- test/e2e/app.test.mjs`
Expected: no whitespace errors and no direct `DSH_LINUX_CLAUDE_CHROME` override in the enabled launch. Leave uncommitted.

---

### Task 6: Documentation and live site-permission gate

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-12-13-claude-chrome-mcp-design.md`

**Interfaces:**
- Consumes: working Tasks 1–5 and the user's real Claude-connected Chromium browser.
- Produces: reproducible opt-in instructions and a checked/failed live-gate result.

- [ ] **Step 1: Document the feature and limitations**

Add the experimental feature, `claudeChrome: true` example, Claude 2.1.346 test basis, extension 1.0.36+ and direct-plan prerequisites, one-Session limit, approval table, JavaScript default, secret-handling limitation, unsupported flag warning, sandbox boundary, and extension recovery steps.

- [ ] **Step 2: Check the documentation diff**

Run: `git diff --check && git diff -- README.md`
Expected: no private account data, secrets, unsupported claims, or claims that live browsing has already passed.

- [ ] **Step 3: Run the real-browser gate**

Use a local test page on a fresh loopback origin and the user's existing Claude-connected browser. Verify `list_connected_browsers`, read-only tab context, approved navigation, expected page text, and an in-memory screenshot. Verify denied JavaScript and a batch containing it cause no page mutation. Ask the user to complete any extension prompt manually; never bypass it.

- [ ] **Step 4: Record the gate outcome**

Update the design's Verification section with the Claude/extension versions, exact site-permission behavior, and each checked result. If DSH must answer MCP elicitation for this flow, record the failure and stop for an adapter-versus-Browse decision; do not continue to final delivery as a working browser integration.

- [ ] **Step 5: Review the task diff without committing**

Run: `git diff --check`
Expected: no whitespace errors. Leave uncommitted.

---

### Task 7: Whole-branch verification and independent review

**Files:**
- Review all Task 1–6 changes.

**Interfaces:**
- Consumes: every previous task and a passing or explicitly stopped live gate.
- Produces: a verified, uncommitted feature diff ready for a user-requested PR.

- [ ] **Step 1: Run the complete suite**

Run: `npm test`
Expected: exit code 0, no failures; report skips and any account-dependent tests that were not run.

- [ ] **Step 2: Obtain an independent code and security review**

Use a fresh reviewer with only the design, plan, and final diff. Require review of nested batch policy, environment gating, secret claims, denial-before-execution, and changes to existing connector behavior. Fix or answer every substantiated finding.

- [ ] **Step 3: Run the required UI/UX review**

Give a UI/UX reviewer the opt-in flow, error recovery, and live evidence. Check discoverability, permission clarity, and failure feedback. Apply relevant findings; report anything that cannot be visually verified.

- [ ] **Step 4: Inspect the final diff and working tree**

Run: `git diff --check && git status --short && git diff --stat`
Expected: only the design, plan, feature, tests, and documentation are present; no generated runtime edit, dependency change, credential, or unrelated file.

- [ ] **Step 5: Report completion without committing**

Report the feature behavior, all verification evidence, remaining limitations, and that the branch is uncommitted. Ask before committing, pushing, or opening a PR.
