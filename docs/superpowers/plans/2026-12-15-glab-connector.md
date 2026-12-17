# GitLab Connector Through glab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the existing `gitlab` connector reuse the Host's `glab mcp serve` login while retaining remote MCP as an explicit fallback.

**Architecture:** `gitlabTransport` selects the configuration emitted by the existing first-party connector. The `glab` path keeps the `gitlab` namespace, loads its large tool catalog on demand, and gets its own explicit safe-read list; setup enables it without storing a second token.

**Tech Stack:** Node.js ES modules, node:test, DSH MCP client, Electron setup page, `glab` stdio MCP.

**Spec:** `docs/superpowers/specs/2026-12-15-glab-connector-design.md`

## Global Constraints

- No new dependencies, commits, pushes, credential reads, or GitLab writes.
- Preserve `remote` behavior when `gitlabTransport` is absent or invalid.
- Keep the server name `gitlab`; `glab` mode must not reference `GITLAB_MCP_TOKEN`.
- Keep remote MCP as the default: glab 1.131.0 removed `glab mcp serve`, so the stdio transport is a compatibility option for 1.130 and earlier, not the supported upstream successor.
- Use `DSH_LINUX_GLAB` when set, otherwise `glab`; pass a valid `gitlabHost` as `GITLAB_HOST`.
- The global connector does not track each Session's cwd. Tests and documentation require explicit `-R group/project` for repository operations.
- Do not run the repository's `scripts/dev-install.sh`: its `rm -rf` needs separate confirmation. Refresh only the runtime's copied `plugins/src/` files for tests.

## Review Focus

- An old settings file must not silently change accounts or transports; Task 1 pins the remote default.
- `glab_api`, secret/file reads, downloads, and writes must not inherit read approval; Task 2 pins these denials.
- On-demand loading must not strand the agent behind an approval for `load_tools`; Tasks 1 and 2 pin config and execution.
- Selecting `glab` with a populated but hidden token field must not save or validate that token; Task 3 pins it.
- A missing or too-old `glab` must fail setup before any settings or credentials are written; Task 3 pins the no-partial-write case.

---

### Task 1: GitLab transport configuration

**Files:**
- Modify: `plugins/src/context.js:101-159`
- Test: `plugins/test/context.test.js:105-115`

**Interfaces:**
- Consumes: existing `connectorServers(settings, env)` and `CONNECTORS`.
- Produces: `settings.gitlabTransport === 'glab'` returns stdio `{ command, args: ['mcp', 'serve'], env, toolLoading: 'on-demand' }`; every other value returns the existing remote config.

- [ ] **Step 1: Write failing transport tests**

Add assertions for: the unchanged remote default; `glab` command and args; `DSH_LINUX_GLAB=/opt/glab`; valid `gitlabHost` forwarded as `GITLAB_HOST`; invalid or absent host omitted; `toolLoading === 'on-demand'`; and no `Authorization`, `expandTemplates`, or token reference anywhere in the `glab` config.

- [ ] **Step 2: Run the focused test and confirm the new assertions fail**

Run: `node --test plugins/test/context.test.js`
Expected: remote cases pass, `glab` cases fail because the config is still streamable HTTP.

- [ ] **Step 3: Implement the transport branch**

In `CONNECTORS.gitlab.config(settings, env)`, return the stdio config only for an exact `gitlabTransport === 'glab'`. Use `env.DSH_LINUX_GLAB || 'glab'`; build the child env without credential references. Leave `connectorServers()` unchanged.

- [ ] **Step 4: Re-run the focused test**

Run: `node --test plugins/test/context.test.js`
Expected: all context tests pass.

### Task 2: Safe on-demand glab tools end to end

**Files:**
- Modify: `plugins/src/connector-approvals.js:23-32`
- Test: `plugins/test/connector-approvals.test.js:94-104`
- Create: `test/support/glab-mcp-fixture.mjs`
- Test: `test/e2e/headless.test.mjs` beside the other connector tests

**Interfaces:**
- Consumes: Task 1's stdio config and DSH's `load_tools({ tools: string[] })` API.
- Produces: `GLAB_READ_TOOLS`, included in the default `readTools` as full `mcp__gitlab__…` names.

- [ ] **Step 1: Write failing approval tests**

Require `load_tools`, `glab_mr_list`, `glab_mr_view`, `glab_mr_diff`, `glab_issue_list`, `glab_issue_view`, `glab_ci_list`, `glab_ci_get`, `glab_ci_status`, `glab_ci_trace`, `glab_mr_approvers`, `glab_mr_issues`, `glab_incident_list`, `glab_incident_view`, `glab_issue_board_view`, `glab_iteration_list`, `glab_label_get`, `glab_label_list`, `glab_milestone_get`, `glab_milestone_list`, `glab_release_list`, `glab_release_view`, `glab_repo_contributors`, `glab_repo_list`, `glab_repo_search`, `glab_repo_view`, `glab_schedule_list`, `glab_search_semantic`, `glab_todo_list`, `glab_user_events`, and `glab_version` to pass.

Require `glab_api`, `glab_mr_update`, `glab_mr_merge`, `glab_ci_artifact`, `glab_release_download`, `glab_securefile_get`, `glab_token_list`, `glab_mcp_serve`, `glab_auth_status`, `glab_ci_lint`, `glab_ci_config_compile`, and an unknown `glab_future_read` to ask. Repeat one safe name under `mcp__other__…` and require it to ask. Also require flag-like positionals, browser/token/file/live flags, malformed arguments, and unknown top-level inputs to ask even under a reviewed read name.

- [ ] **Step 2: Run the approval tests and confirm they fail**

Run: `node --test plugins/test/connector-approvals.test.js`
Expected: the `glab` safe reads ask because no exceptions exist yet.

- [ ] **Step 3: Add the bounded safe-read list**

Export `GLAB_READ_TOOLS` with exactly the safe names above, map them to full tool names, and include them beside `GITLAB_READ_TOOLS` in the default `readTools`. Validate arguments with an explicit read-only flag allowlist; do not loosen `classify()` or infer safety from `glab` annotations.

- [ ] **Step 4: Add the stdio MCP fixture and failing end-to-end test**

The executable fixture ignores the `mcp serve` arguments, exposes `glab_mr_list` and `glab_mr_update`, returns `MR-CANARY` for the read, and logs every called tool plus `GITLAB_HOST` to `FIXTURE_LOG`.

Add `connectors: glab transport loads tools on demand, runs reads and holds writes` with settings `{ connectors: ['gitlab'], gitlabTransport: 'glab', gitlabHost: 'gitlab.example.com' }` and `DSH_LINUX_GLAB` pointing to the fixture. Script the model to load both tools, call the list, then attempt the update. Assert: only the loader is initially eager; `glab_mr_list` reaches the fixture with the forwarded host; the update never does; the run ends `WRITE-HELD`.

- [ ] **Step 5: Refresh the runtime copy and run the focused suites**

Copy `plugins/src/` over `runtime/node_modules/dsh-linux-plugins/src/` without deleting anything, then run:

```sh
node --test plugins/test/context.test.js plugins/test/connector-approvals.test.js
node --test --test-concurrency=1 --test-name-pattern='connectors: glab transport' test/e2e/headless.test.mjs
```

Expected: unit tests pass; the end-to-end test proves on-demand loading and fail-closed writes through real DSH.

### Task 3: Setup choice and documentation

**Files:**
- Modify: `shell/src/setup.js:105-135,171-250`
- Modify: `shell/ui/setup.html:44-53`
- Modify: `shell/ui/setup.js:32-37,44-50,106-108`
- Test: `shell/test/setup.test.js`
- Test: `test/e2e/app.test.mjs:1095-1158` (existing first-run UI scenario)
- Modify: `README.md:58`

**Interfaces:**
- Consumes: Task 1's `CONNECTORS.gitlab.config` and Task 2's usable on-demand connector.
- Produces: `setupState().gitlabTransport` (`'remote'` or `'glab'`); `applySetup({ gitlabTransport })`; exported `glabMcpAvailable(env)` returning a boolean.

- [ ] **Step 1: Write failing setup tests**

Cover: `glab` enables `gitlab` with no token and no credential file; the token checker is not called even when a hidden token value is submitted; a failed `glabMcpAvailable` check rejects before settings or other credentials are written; `setupState` returns the saved transport; and existing token-based `saveGitlab` tests still select remote.

Inject `checkGlab` into `applySetup`, defaulting to `glabMcpAvailable`, so tests never depend on the machine's CLI.

- [ ] **Step 2: Run setup tests and confirm the new cases fail**

Run: `node --test shell/test/setup.test.js`
Expected: current setup has no transport selection or glab availability path.

- [ ] **Step 3: Implement setup state, validation, and the UI**

`glabMcpAvailable` runs `<DSH_LINUX_GLAB || glab> mcp serve --help` with a 5-second timeout and ignored stdio. `applySetup` resolves an omitted transport from current settings, validates explicit `glab` before writes, adds `gitlab` to connectors without storing a token, and validates a token only in remote mode.

Add a `gitlab-transport` select with `remote` and `glab`, submit its value, restore it in `init`, and hide the token label/input while showing a short `glab mcp serve` hint in `glab` mode. Keep remote as the initial default.

Extend the existing first-run UI scenario to assert that remote is the initial
selection, selecting `glab` hides the token input and shows the hint, and
returning to remote restores the token input. Keep its submitted connector
choices unchanged.

- [ ] **Step 4: Update user documentation and run focused checks**

Document the existing-login option, remote-token fallback, on-demand `glab` tools, and explicit `-R group/project` requirement. Correct the statement that every connected tool definition is eager.

Run:

```sh
node --check shell/ui/setup.js
node --test shell/test/setup.test.js
```

Expected: syntax and all setup tests pass.

### Task 4: Whole-change verification

**Files:**
- Review all modified source, test, design, and plan files; do not edit generated runtime copies back into source.

- [ ] **Step 1: Run the narrow connector suites together**

Run the Task 1, Task 2, and Task 3 focused commands after the final runtime refresh. Expected: all pass.

- [ ] **Step 2: Run the repository suite**

Run: `npm test`
Expected: all unit, headless, desktop, and pipeline tests pass. If a failure appears unrelated, rerun the same test against unmodified `main` before attributing it.

- [ ] **Step 3: Review the final diff and live-install boundary**

Inspect `git diff --check`, `git status --short`, and the full diff. Confirm no credentials, generated runtime files, or unrelated work entered the change.

Do not commit, push, open a PR, install a replacement `.deb`, or restart the user's app. Report the tested change and ask separately before building/replacing the installed package and restarting DSH to activate `gitlabTransport: 'glab'` for this profile.
