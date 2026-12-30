# GitHub Handoff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add approval-gated Host tools that push an approved local commit and create its GitHub pull request without copy/paste.

**Architecture:** One Host plugin builds fixed `git`/`gh` argv and validates repository state before every mutation. A pre-execute approval binds the action to the full request hash; no credentials or arbitrary command text cross the tool boundary.

**Tech Stack:** Node.js ES modules, `node:test`, DSH `defineTool`, existing JSON settings and Cordis YAML composition.

**Spec:** `docs/superpowers/specs/2026-12-29-github-handoff-design.md`

## Global Constraints

- Preserve the command sandbox and credential scrubbing; never pass secrets to the model.
- No new dependencies, live GitHub writes, commits or pushes from this implementation session.
- Use exact argv allowlists, non-force push only, and one-shot approval for every mutation.
- Use vendored Node 24 for all tests.
- Leave all edits uncommitted in the isolated worktree.

## Review Focus

- A branch containing refspec or option syntax must never select another destination; cover it in Task 1 validation tests.
- A moved branch must not change the approved source commit; push an exact SHA refspec and test the argv in Task 1. A remote head change after PR creation must return a loud readback mismatch with the PR URL.
- A repository hook must not inherit Host credentials; assert the fixed Git config in Task 1 argv tests.
- A long PR body must not hide content from approval; refuse over 6000 characters and exclude both tools from remembered approvals.
- A tool absent from the real composition could pass unit tests but never help the user; Task 2 runs real headless DSH and checks both registration and fail-closed behavior.

---

### Task 1: Fixed GitHub handoff operations

**Files:**
- Create: `plugins/src/github-handoff.js`
- Create: `plugins/test/github-handoff.test.js`
- Modify: `plugins/package.json`
- Modify: `plugins/src/settings.cjs`
- Modify: `bundle/cordis.patch.yml`
- Modify: `plugins/src/session-allow.js`
- Modify: `plugins/src/client.js`
- Modify: `plugins/test/session-allow.test.js`
- Modify: `plugins/test/session-allow-client.test.js`

**Interfaces:**
- Consumes: `defineTool` from `@deepseek-ai/dsh-tools`; `readSettings()` from `settings.cjs`; Host `tools.register`, `tools/pre-execute`, and optional approval policy.
- Produces: `github_push({ cwd, repository, branch, commit })` and `github_create_pull_request({ repository, base, head, commit, title, body })`; each returns `{ exitCode, output }` plus the approved target fields. Export pure validators, command builders, `decide`, and `run` for focused tests.

- [ ] **Step 1: Write failing validation and argv tests**

  Cover valid fixed argv; reject default branches, refspecs, options, non-GitHub or credential-bearing origins, malformed repositories/SHAs, detached HEADs and body-file/environment inputs. Assert `core.hooksPath=/dev/null`, closed stdin, prompt suppression and bounded output.

- [ ] **Step 2: Run the tests and verify RED**

  Run: `PATH="$PWD/vendor/$(node -p process.arch)/node/bin:$PATH" node --test plugins/test/github-handoff.test.js`
  Expected: FAIL because `../src/github-handoff.js` does not exist.

- [ ] **Step 3: Implement the minimal plugin and composition export**

  Implement the two tools and helpers above. `github_push` verifies canonical root, branch, HEAD, one effective SSH origin and the live default branch before pushing `<SHA>:refs/heads/<branch>` through a frozen config and direct validated URL, then verifies remotely and sets upstream. PR creation verifies the remote SHA before `gh pr create` and reads back the created PR. Read only `github.sshAuthSock` from settings; all other environment comes from the trusted Host.

- [ ] **Step 4: Run the focused tests and verify GREEN**

  Run the Step 2 command. Expected: all validation, argv, execution and stale-state tests pass.

- [ ] **Step 5: Write and verify the failing approval tests**

  Assert that every call asks, the reason contains repository/branch/commit plus full-request SHA-256 and the complete reviewable content, and approval-off calls receive an explanatory denial. Test that remembered grants and the remember checkbox cannot apply to either tool.

- [ ] **Step 6: Implement the pre-execute approval hook and verify GREEN**

  Add exact-name hook handling and request hashing without additional console/debug logging of PR bodies or credentials. Run the focused file again; expected: all tests pass.

### Task 2: Real composition, documentation and verification

**Files:**
- Modify: `test/e2e/headless.test.mjs`
- Modify: `README.md`
- Review: all Task 1 files

**Interfaces:**
- Consumes: the two tools and approval behavior from Task 1.
- Produces: a real-DSH fail-closed regression test and user documentation for the approval flow and optional SSH socket setting.

- [ ] **Step 1: Add the failing headless regression**

  Script the model to call `github_push` and `github_create_pull_request` with fake `git`/`gh` on `PATH`. Assert both tools are offered, Workspace Write holds both for approval, neither fake executable is invoked, and the model receives the approval-required result.

- [ ] **Step 2: Run only the new headless test and verify RED**

  Run: `PATH="$PWD/vendor/$(node -p process.arch)/node/bin:$PATH" node --test --test-concurrency=1 --test-name-pattern='github handoff' test/e2e/headless.test.mjs`
  Expected: FAIL because the bundle does not mount the new plugin.

- [ ] **Step 3: Mount the plugin and document the workflow**

  Insert the `dsh-linux-plugins/github-handoff` row beside connector approvals. Document the two operations, mandatory fresh approval, Workspace Write requirement, exact-commit/non-force checks and optional `github.sshAuthSock`.

- [ ] **Step 4: Verify focused integration and unit suites**

  Re-run Step 2, then `PATH="$PWD/vendor/$(node -p process.arch)/node/bin:$PATH" npm --prefix plugins test`. Expected: all pass with no fake mutation executed.

- [ ] **Step 5: Run the complete repository verification and review**

  Run: `PATH="$PWD/vendor/$(node -p process.arch)/node/bin:$PATH" npm test`
  Expected: unit, desktop e2e and pipeline suites pass. Inspect `git diff --check` and the full diff, then address independent security/correctness findings. Do not commit or publish.
