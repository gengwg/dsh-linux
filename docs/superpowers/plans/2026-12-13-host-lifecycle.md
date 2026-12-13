# Host Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve running DSH work across Electron restart or optional background Quit, with secure reconnection and no duplicate or unconfirmed destructive host replacement.

**Architecture:** A plain-Node detached supervisor owns DSH, its process group, redacted logs, and a locked private state directory. Electron ensures/attaches through `host.js`, queries sessions through an authenticated main-process `HostClient`, and uses separate compatible-page restart, strict no-page recovery, and Quit policies.

**Tech Stack:** Electron 44, Node 24 built-ins, node:test, existing CDP harness, electron-builder.

**Spec:** `docs/superpowers/specs/2026-12-13-host-lifecycle-design.md`

## Global Constraints

- No new dependencies and no changes to upstream DSH packages.
- Keep `electronFuses.runAsNode: false`; ship the self-contained supervisor outside ASAR and run it with the bundled plain Node.
- Never log the launch token or Cookie. Restrict and agent-fence the computed `host/` state directory; keep `dsh.log` readable for diagnostics.
- Never start a second host from missing/malformed state alone, and never convert `unknown` activity to idle in no-page recovery.
- Validate PID plus `/proc` start time and owner nonce before attach or signals; reclaim only after the PGID is empty.
- Do not load an old web page for stale identities. Defer `ensureProfile()` until the new-host path.
- No commits or pushes unless the user explicitly asks.

## Review Focus

- Supervisor dies between DSH spawn and ready publication: recover by owner identity or block, never start over a live PGID (Tasks 1–2).
- Both recorded processes exit while a SIGTERM-ignoring grandchild remains: escalate and reclaim only after the group disappears (Task 2).
- Activity RPC fails during no-page draining: offer Retry/destructive Stop, never automatic restart (Task 3).
- Upgrade replaces frontend files while the old host remains: show only the local waiting view and defer profile repair (Task 4).
- Real `app.relaunch()` invalidates the original test child: rediscover Electron and clean up the recorded host on every failure path (Task 6).

---

### Task 1: Supervisor and private state protocol

**Files:**
- Create: `shell/src/host-process.js`
- Create: `shell/test/host-process.test.js`
- Modify: `shell/electron-builder.config.cjs`
- Test: `shell/test/build-version.test.js`

**Interfaces:**
- Produces: standalone `runSupervisor(config)`; config carries `node`, `dshBin`, `profile`, `env`, `cwd`, `stateDir`, `logFile`, `identity`, and remote-access args.
- Produces: mode-0700 `stateDir/host/` with an owner lock and atomic `starting`/`ready` records containing `version`, `nonce`, `supervisor`, `dsh`, `url`, and `identity`.

- [ ] Write failing tests for complete starting/ready records, token redaction, restrictive pre-existing paths, atomic lock exclusion, owner-nonce cleanup, and readiness/exit behavior.
- [ ] Run `node --test shell/test/host-process.test.js` and confirm the new assertions fail because the supervisor does not exist.
- [ ] Implement the self-contained supervisor using only Node built-ins: claim lock, publish starting before spawn, record DSH immediately, redact pipes, publish ready, and clean up the owned PGID and lock.
- [ ] Add the supervisor as an `extraResources` file and a packaging test that requires plain Node outside ASAR with `runAsNode: false` unchanged.
- [ ] Run `node --test shell/test/host-process.test.js shell/test/build-version.test.js` and confirm PASS.

### Task 2: Ensure, attach, and stop hosts

**Files:**
- Modify: `shell/src/host.js`
- Modify: `shell/test/host.test.js`

**Interfaces:**
- Consumes: the supervisor executable/config from Task 1.
- Produces: `startHost(options) -> {url, child?, attached, stale, orphaned, supervisor, dsh, identity, nonce}`; options add `supervisor`, `stateDir`, `identity`, and `beforeStart()`.
- Produces: `stopHost(handle, graceMs?)` accepting a ChildProcess or recorded handle and resolving only after the owned PGID is gone or the bounded post-SIGKILL check ends.

- [ ] Extend failing integration tests for ensure/attach with the same PID/URL, `beforeStart` only on a new host, stale/orphaned classification, racing-start exclusion, PID-reuse rejection, malformed live state, surviving grandchildren, and SIGTERM-ignoring descendants.
- [ ] Run `node --test shell/test/host.test.js` and confirm the new assertions fail on the current Electron-owned implementation.
- [ ] Implement readiness polling, live-state validation, supervisor spawning, attachment, stale/orphaned recovery handles, and bounded whole-group shutdown while retaining existing `hostEnv`, `remoteAccess`, `selectEngram`, and `userPath` behavior.
- [ ] Run `node --test shell/test/host.test.js shell/test/host-process.test.js` and confirm PASS with no leftover fixture PIDs.

### Task 3: Authenticated activity and Quit/recovery policies

**Files:**
- Create: `shell/src/host-client.js`
- Create: `shell/test/host-client.test.js`
- Create: `shell/src/quit.js`
- Create: `shell/test/quit.test.js`
- Modify: `shell/src/idle-restart.js`
- Modify: `shell/test/idle-restart.test.js`

**Interfaces:**
- Produces: `createHostClient(launchUrl, {fetchImpl?, timeoutMs?}).listRunning() -> Promise<string[]>`; token/Cookie stay private and Cookie is reused/renewed.
- Produces: `createQuitCoordinator({checkRunning, ask, quit}).request() -> Promise<'stop'|'preserve'|'cancelled'>`.
- Produces: strict no-page recovery with `idle | busy | unknown`; unknown permits only Retry, explicit destructive Stop, or background Quit.

- [ ] Write failing fake-server tests for token exchange, same-origin RPC, Cookie reuse/renewal, malformed responses, and timeouts.
- [ ] Write failing policy tests for idle/busy/unknown, preserve/stop/cancel, coalesced Quit, strict recovery errors, and legacy compatible-page fail-open behavior.
- [ ] Run the three focused test files and confirm the new APIs are missing.
- [ ] Implement `HostClient`, the Quit coordinator, and the smallest strict recovery extension that leaves the existing compatible-page coordinator contract intact.
- [ ] Run `node --test shell/test/host-client.test.js shell/test/quit.test.js shell/test/idle-restart.test.js` and confirm PASS.

### Task 4: Electron lifecycle wiring and stale-identity waiting view

**Files:**
- Modify: `shell/src/main.js`
- Create: `shell/ui/host-waiting.html`
- Create: `shell/test/main-lifecycle.test.js`
- Modify: `test/support/app-ui.mjs`

**Interfaces:**
- Consumes: Tasks 1–3 host, activity, recovery, and Quit interfaces.
- Produces: menu IDs `restart-shell` and `quit`; preserve-on-relaunch, background Quit, compatible replacement, and strict stale/orphan recovery paths.

- [ ] Write failing wiring tests for Restart preserving the host, Quit cancel not latching `quitting`, attachment before `ensureProfile`, stale identity never loading the old URL, and update/settings still entering host replacement.
- [ ] Implement host/client creation, attached liveness monitoring, preserve/stop quit modes, Restart and Quit menus, strict recovery, local waiting HTML, and new-host-only profile repair.
- [ ] Run `node --test shell/test/main-lifecycle.test.js shell/test/idle-restart.test.js shell/test/quit.test.js` and confirm PASS.
- [ ] Run the existing desktop smoke subset and verify ordinary startup, tray hide, settings restart, and unexpected-host-exit dialogs still work.

### Task 5: Fence connection credentials from agents

**Files:**
- Modify: `plugins/src/secret-paths.cjs`
- Modify: `plugins/test/secret-paths.test.js`

**Interfaces:**
- Consumes: `stateDir/host/` from Tasks 1–4.
- Produces: the same computed private path in `hiddenPaths(env)` for default and `XDG_STATE_HOME` homes.

- [ ] Add failing assertions for file read/grep refusal and bubblewrap command masking of the host-state directory while `dsh.log` remains readable.
- [ ] Run `node --test plugins/test/secret-paths.test.js` and confirm the new assertions fail.
- [ ] Add the computed host-state path to the shared fence without hiding the whole log directory.
- [ ] Run `node --test plugins/test/secret-paths.test.js` and confirm PASS.

### Task 6: Real Quit/relaunch end-to-end proof

**Files:**
- Modify: `test/support/cdp.mjs`
- Modify: `test/e2e/app.test.mjs`

**Interfaces:**
- Consumes: production `restart-shell` and `quit` menu IDs and the recorded host state.
- Produces: optional main-process Inspector control and relaunch-safe cleanup; no production test hook.

- [ ] Add Inspector support that invokes actual menu items and controls native dialog responses; export main-PID discovery and make cleanup rediscover relaunched Electron while retaining host-PID cleanup.
- [ ] Add the e2e: held tool PID, cancelled Quit, real Restart, new Electron PID, unchanged host/origin/session/tool PID, then release and verify the original final answer and idle state.
- [ ] Run `node --test --test-concurrency=1 --test-name-pattern='preserves a running turn across Quit cancellation and Restart' test/e2e/app.test.mjs` and confirm PASS.
- [ ] Inspect mock-LLM logs to prove no continuation request and inspect processes to prove no test shell/host remains.

### Task 7: Primary-source comparison and final verification

**Files:**
- Create: `docs/superpowers/upstream/host-lifecycle-references.md`
- Modify: `README.md`

**Interfaces:**
- Produces: a short primary-source note on reconnectable process architectures; infrastructure/neocloud blogs are included only if directly relevant.

- [ ] Verify current public OpenCode and remote-development process/reconnection behavior against primary documentation or source, recording URLs and the limited design lesson; do not copy unverified product claims.
- [ ] Document Restart, background Quit, destructive logout, and reconnection in `README.md`.
- [ ] Run focused tests, `npm test`, a package build, and the packaged real-relaunch e2e; separate the three known npm-signature baseline failures from regressions.
- [ ] Have a fresh reviewer inspect the complete diff and test evidence, fix every correctness finding, rerun affected checks, and run `git diff --check` plus a final process-leak check.
