# Desktop portal completion and local package build

## Intent and scope

An external web link must not be reported as opened merely because the desktop
portal returned a request handle. Keep the requesting D-Bus connection alive
until the portal reports the interaction's outcome.

Implement this for the shared opener used by chat, setup and Agent accounts,
then build and validate a local Debian candidate. Do not install it on the host,
restart the running app, publish a release, or upgrade unrelated runtime pins.

The earlier public-release security hold remains in effect. The current runtime
audit still reports upstream high-severity findings. A working local candidate
does not clear that hold.

## Approaches

- **Selected by the user:** add the exact runtime dependency
  `dbus-native@0.16.3` and its locked transitive dependencies. Use its D-Bus
  implementation rather than maintaining a new wire codec.
- **Not selected:** a GDBus C helper. This uses established system libraries but
  adds native build tooling, per-architecture packaging and an older-Ubuntu ABI
  requirement.
- One-shot command clients cannot retain ownership of a portal request.
  `gio open` does not reliably force the portal or expose structured outcomes.

Inspect the approved package's source and install scripts, install with scripts
disabled into private worktree dependencies, and audit the resulting lockfile.
The package's Node requirement is compatible with the current pinned tools; no
Node or Electron upgrade is part of this change.

## Contract

Keep the existing caller-facing `openInBrowser` Promise interface and HTTP(S)
validation. Its Promise resolves only when the portal reports `Response=0`, or
when a permitted direct fallback completes successfully.

| Observation | Result | Direct fallback |
| --- | --- | --- |
| Non-web URL | Reject before connecting | Never |
| Bus unavailable before sending OpenURI | Try the existing direct opener | Allowed |
| Portal service/method definitely unavailable | Try the existing direct opener | Allowed |
| OpenURI returns a request handle | Keep waiting | Never yet |
| Matching Response 0 | Resolve | Never |
| Matching Response 1 | Report cancellation and reject | Never |
| Matching Response 2 | Report unsuccessful completion and reject | Never |
| Permission/policy refusal | Report refusal and reject | Never |
| Timeout, lost reply or connection loss after sending | Report unconfirmed outcome and reject | Never |
| Malformed or unexpected response | Reject without claiming success | Never |

Response 2 means the interaction ended another way, not necessarily a safe
invitation to launch again. Conservatively surface it rather than bypassing a
user decision or opening twice.

My proposed budgets are five seconds for transport/request setup and two minutes
after receiving a handle for the potentially interactive chooser. These are
internal operation budgets, not a new user setting. Tests can use shorter
budgets at the transport boundary. Expiry must never trigger a duplicate open.

## Connection ownership and matching

Each opening owns its connection, timers and listeners. Register response
handling before sending OpenURI, use a random handle token, and reconcile the
actual returned request path. An early response must not be lost, including
when the returned path differs from the predicted one.

Accept responses only from the portal service for this operation's request.
Validate message shape and outcome at that boundary. Settle once; close the
connection and clear timers/listeners on every terminal path. Concurrent opens
must not consume one another's responses. Do not log full URLs or authentication
data in new diagnostics.

The supplied environment determines the bus address. Tests must use private
session buses, never the user's desktop bus. Agent accounts must pass its
environment through to the shared opener.

## Causal map

```text
chat/setup/Agent accounts
  -> shared HTTP(S) validation and fallback policy
  -> persistent portal request transport (new module)
  -> session bus / OpenURI / Request.Response
  -> resolve or reject -> existing UI/logging paths

shell/package.json + shell/package-lock.json
  -> bundled dbus-native production dependency
  -> electron-builder package -> installed-app checks

private-bus fixture
  -> protocol regressions + Electron journeys
  -> Ubuntu package checks using the same fixture
```

Likely touched areas:

```text
shell/src/external-link.js
shell/src/desktop-portal.js (new)
shell/src/agent-accounts.js
shell/package.json
shell/package-lock.json
shell/test/external-link.test.js
test/support/ (private portal fixture)
test/e2e/app.test.mjs
test/container/run-in-ubuntu.sh
```

## Verification

First add a failing private-bus test that returns a handle but delays the final
response. Prove that the caller stays connected and does not resolve early.
Cover success, cancellation, Response 2, denied calls, unavailable service,
unanswered calls, missing final response, early signals, changed handles,
unrelated signals, connection loss, concurrency and cleanup. Retain the
attempt-recording negative control and the HTTP(S) refusal tests.

Replace log-and-exit busctl mocks with a service on a real isolated session bus
for the relevant Electron journeys. Keep the fake direct opener so tests do not
launch a user's browser. Run focused checks first, then the complete `npm test`
with the default scratch location, followed by independent review.

Build a uniquely stamped local candidate with the repository's existing build
version mechanism; do not create a release tag or promote the base version.
Inspect the Debian archive and packaged dependency presence, generate a checksum,
and run the existing clean-install checks on Ubuntu 24.04 and 26.04 in temporary
local Docker containers with Chromium sandboxing enabled. These containers use
the project's existing sandbox-test capabilities, not a host installation.

## Load-bearing assumptions

- The approved client can expose the message sender, request path and transport
  failures needed by the policy. Verify from its pinned source and protocol tests.
- The library is included in the Electron package. Verify archive contents and
  installed-app portal tests, not just source tests.
- Both supported Ubuntu versions implement the used OpenURI/Request contract.
  Avoid the newer SchemeSupported method and validate on both package targets.
- Public-release security findings are independent of this opener fix. Preserve
  the hold and report audit results separately; do not force dependency upgrades.

## References

- [Portal Request contract](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Request.html)
- [OpenURI contract](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.OpenURI.html)
- [Approved client metadata](https://registry.npmjs.org/dbus-native/0.16.3)
