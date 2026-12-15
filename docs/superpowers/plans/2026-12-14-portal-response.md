# Desktop Portal Response Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended here) or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Wait for the desktop portal's final result, verify the opener end to end, and deliver a validated local Debian candidate.

**Architecture:** Keep web-URL validation and direct-fallback policy in the shared opener. A small transport module owns one persistent D-Bus connection per request, using the approved client. Test it against an isolated real session bus before exercising the same path through Electron and the packaged app.

**Tech Stack:** Existing JavaScript/Node/Electron, `dbus-native@0.16.3`, private `dbus-daemon` fixtures, electron-builder and local Docker.

**Spec:** Approved design:

```text
docs/superpowers/specs/2026-12-13-portal-response-design.md
```

## Global Constraints

- Preserve the caller-facing `openInBrowser` Promise interface and HTTP(S) validation.
- Add only the approved `dbus-native@0.16.3` dependency and its locked transitives; disable install scripts and audit the result.
- Setup/request deadline: 5,000 ms. Interactive response deadline after the handle: 120,000 ms. Transport tests may supply shorter budgets.
- Resolve only on matching Response 0 or a successful permitted direct fallback.
- No direct fallback after cancellation, Response 2, permission refusal, malformed response, or an ambiguous outcome after sending.
- One connection per opening; register reception before invoking OpenURI; accept only the portal's response for the returned handle; settle and clean up once.
- Use only private test buses with no desktop service activation; never open the user's browser from a test.
- Keep default test scratch outside the repository and outside `/tmp` for sandboxed app fixtures.
- No host installation, app restart, release publication, tags, unrelated runtime upgrades, commits or pushes without separate authorization.
- Keep the public-release security hold. Build only a uniquely stamped local candidate and report audit findings separately.

## Review Focus

1. Response before method return, changed handle, or wrong sender/path: wait for the actual request and reject spoofing (Task 1).
2. A chooser remains open or is cancelled: keep its connection alive, do not report success or launch a fallback (Tasks 1–2).
3. Portal/bus disappears or never replies: distinguish pre-send unavailability from post-send uncertainty and never reconnect/retry the operation (Task 1).
4. Concurrent openings and late signals: isolate request outcomes and release every timer/socket/listener (Task 1).
5. Missing service or packaged dependency: never activate a real desktop service in tests, and verify the shipped client on both Ubuntu targets (Tasks 1–3).

## File responsibilities

```text
shell/src/desktop-portal.js                 New: D-Bus request lifecycle and outcomes
shell/src/external-link.js                  Existing URL guard, fallback and logging policy
shell/src/agent-accounts.js                 Forward the caller's environment
shell/package.json, shell/package-lock.json Approved runtime dependency
shell/test/desktop-portal.test.js           New: private-bus transport regressions
shell/test/external-link.test.js            Opener policy and regression tests
test/support/desktop-portal.mjs             New: isolated bus and controllable fake portal
test/e2e/app.test.mjs                       Replace busctl mocks with the real protocol fixture
test/container/run-in-ubuntu.sh            Make test-fixture client dependencies available
shell/electron-builder.config.cjs          Change only if archive checks show dependency omission
```

---

### Task 1: Persistent portal transport and opener policy

**Interfaces:**

```js
// Internal transport; caller supplies a validated HTTP(S) URL.
requestPortalOpen(url, {
  env = process.env,
  requestTimeoutMs = 5000,
  responseTimeoutMs = 120000,
} = {}) -> Promise<PortalOutcome>

// PortalOutcome is one of:
{ status: 'opened' }
{ status: 'unavailable', reason: 'bus' | 'service' | 'method' }
{ status: 'cancelled' }
{ status: 'failed', reason: 'portal' | 'denied' | 'protocol' }
{ status: 'unconfirmed', reason: 'timeout' | 'disconnect' }

// Existing public signature remains compatible.
openInBrowser(url, { env, onError, openExternal } = {}) -> Promise<void>

// Test support shared with Task 2.
startPortalFixture({ mode = 'manual' } = {}) -> Promise<fixture>
fixture.env                    // private DBUS_SESSION_BUS_ADDRESS
fixture.requests               // observed URI, sender, options, handle
fixture.nextRequest()          // await the next OpenURI call
fixture.setMode(mode)          // manual, success, cancel, failed, denied,
                               // unavailable, no-reply, no-response, disconnect
fixture.reply(request, handle) // method return, independently of Response
fixture.respond(request, { code, path, source, signature })
fixture.waitForDisconnect(sender)
fixture.close()
```

- [ ] **Isolate and install the approved dependency.** Replace this worktree's shared shell dependency symlink with a private copy. Inspect the pinned package's API/scripts, then add the exact dependency with scripts disabled. Verify the lockfile changes and run production-only audit/signature checks. Do not run forced remediation or modify other worktrees.
- [ ] **Build the private-bus fixture.** Start `dbus-daemon` with a fixture-owned config that omits service activation directories. Own the portal name only when requested. Keep method replies and Response signals independently controllable, track disconnection, and close only fixture-owned processes/connections.
- [ ] **Write and run a public-opener regression against the old implementation.** Return a handle while withholding Response; assert the opening is still pending and the sender remains connected, then emit Response 0. Capture the old one-shot implementation's premature resolution/disconnection as the failing control.
- [ ] **Implement the transport and outcome mapping.** Use the approved library, not a custom codec. Resolve the bus address from the supplied environment; attach transport error/close handlers immediately; disable automatic reconnection. Register response reception before OpenURI, include a random valid handle token, and buffer early responses until the method reply identifies the actual handle. Validate sender/path/signature/body before accepting a result.
- [ ] **Apply fallback policy in the shared opener.** Keep non-web rejection before all I/O. Only `unavailable` permits the direct opener. Preserve timeout logging compatibility; add fixed, URL-free diagnostics for cancellation, refusal, failed/malformed responses and lost connections. Preserve direct-error rejection when the fallback itself fails.
- [ ] **Add the transport/policy matrix.** Success remains pending until Response; cancellation and Response 2 reject with zero direct calls; missing service allows exactly one fallback; denied calls never fall back; no reply, no Response and post-send connection loss reject without retry. Add early/changed-handle, wrong-sender/path, malformed message, concurrent requests and late-signal cases. Assert disconnect/cleanup after every terminal outcome and retain existing scheme-refusal and fallback-failure coverage.
- [ ] **Run the focused checks.**

```bash
node --test shell/test/desktop-portal.test.js shell/test/external-link.test.js
```

Expected: every case passes, no unhandled errors or lingering fixture processes. Record the failing control and green result; do not commit yet.

### Task 2: Caller integration and real-protocol desktop checks

**Consumes:** Task 1's unchanged public opener and `startPortalFixture`.

**Produces:** Real Electron journeys proving that UI success follows the portal outcome, not the handle.

- [ ] **Write the Agent accounts pending-result regression.** On a real private bus, return a handle and hold Response. Verify the usage action remains pending and does not display “Usage opened”; release Response 0 and verify success. Add cancellation and unsuccessful-result cases with no direct invocation.
- [ ] **Forward the caller environment.** The default Agent accounts opener must pass its `env` to the shared opener; retain dependency injection used by the other accounts tests.
- [ ] **Replace the old busctl stubs.** Reuse the private portal fixture for accounts and chat success/fallback/timeout tests. Retain direct-attempt logging before the simulated Snap refusal. Assert the portal sender stays connected until final response, including the installed app path.
- [ ] **Run focused desktop checks, then the whole suite.**

```bash
env -u DSH_LINUX_SCRATCH node --test \
  --test-name-pattern='Agent accounts|clicking a chat URL' test/e2e/app.test.mjs
env -u DSH_LINUX_SCRATCH npm test
```

Expected: focused cases pass and the complete suite has no failures. Report existing opt-in/unavailable skips explicitly. Investigate failures without weakening assertions.
- [ ] **Request independent review.** Review the final response matching, retry policy, cleanup and package dependency boundary; reproduce any valid finding before changing code.

### Task 3: Local Debian candidate and installed-package verification

**Consumes:** The verified opener, approved dependency and private-bus fixtures.

**Produces:** A local `.deb`, checksum and verification report, not a published release.

- [ ] **Prepare package-test dependency access.** The container's source fixtures must be able to load the client from the shell dependency tree. Mount the required shell manifest/dependencies read-only while keeping the installed application under test separate. Do not make the installed app resolve dependencies from the source fixture tree.
- [ ] **Audit both independent lockfiles.** Record native production audit output for shell and runtime. Require the new dependency to introduce no unapproved security findings. Preserve the upstream public-release hold; do not upgrade unrelated pins to make it disappear.
- [ ] **Build without overwriting an earlier candidate.** Use the existing timestamped build version and a dedicated output directory; do not bump the base version or create a tag.

```bash
test -x shell/node_modules/.bin/electron-builder
npm run build -- --config.directories.output="$PWD/dist/portal-response-candidate"
```

- [ ] **Inspect the produced archive.** Confirm version/architecture, sandbox installation assets, the new transport source, `dbus-native` and its runtime dependencies. Compare packaged transport source with the tested source. Generate and verify SHA256SUMS.
- [ ] **Run clean-install tests on both supported distributions.** Supply the exact built artifact through `DEB`; use the existing sandbox-enabled temporary Docker test command, not host installation and not an installed-app `--no-sandbox` workaround.

```bash
DEB=dist/portal-response-candidate/dsh-linux_0.3.0-rc.1_amd64.deb \
  test/container/run-in-ubuntu.sh ubuntu:24.04
DEB=dist/portal-response-candidate/dsh-linux_0.3.0-rc.1_amd64.deb \
  test/container/run-in-ubuntu.sh ubuntu:26.04
```

Expected: both installed-app suites pass with the recorded opt-in/unavailable skips. Inspect failures and actual exercised coverage; source-only success is not package verification.
- [ ] **Deliver the candidate and report.** Include exact version, checksum, source/test/package results, outstanding security hold and any verification limits. Keep the running app untouched and leave Git commits, pushes, tags, installation and publication for separate authorization.

## Self-review

The tasks cover every outcome, timing/ownership rule, supplied-environment rule,
private-bus boundary, full-suite gate and package check in the approved design.
Fixture and transport names are consistent across tasks. No production release
or host installation is implied by building or testing the local candidate.
