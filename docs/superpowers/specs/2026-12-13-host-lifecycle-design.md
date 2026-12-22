# Host Lifecycle and Running-Task Preservation Design

## Intent

Make restarting DSH for Linux non-destructive to running agent turns. An explicit Quit must make the consequence clear: stop active work, or leave the host running and reconnect the next time the app opens.

## Goals

- Add an ordinary **Restart** action that relaunches the Electron shell without stopping the DSH host, agent turns, tool processes, or MCP servers.
- Reconnect a newly opened shell to an existing compatible host instead of starting a second writer for the same profile.
- Let an explicit **Quit** offer **Quit and keep tasks running**, **Stop tasks and quit**, and **Cancel** when sessions are active.
- Preserve the existing **Restart when idle** behavior whenever an update or changed setting requires a host replacement.
- Keep the current close-to-tray behavior and process-group cleanup on a destructive stop.
- Recover safely after an Electron crash and avoid duplicate hosts, stale connection state, leaked launch tokens, and signals to reused PIDs.

## Non-goals and anti-goals

- Do not keep work running across a host/config/runtime replacement; those restarts still wait for idle or explicitly interrupt.
- Do not use Session auto-resume as a substitute: it interrupts tool calls and starts new model turns.
- Do not add a system service, heartbeat daemon, multiple hosts, or support for surviving reboot/logout.
- Do not silently leave an old host paired with an upgraded shell or changed launch settings without a visible pending replacement and **Restart now** action.
- Do not silently turn every Quit into background operation, and do not prompt when no host or active work exists.

## Approaches

**Chosen: a detached host supervisor plus a lifetime lock and private connection state.** Electron starts a small Node supervisor in its own process group. The supervisor owns the DSH child, redacted logging, and atomic state under a private `host/` subdirectory beside `dsh.log`, including the supervisor identity and tokenized loopback URL. Electron can exit and later attach through that state. Stopping the supervisor's process group retains today's cleanup semantics.

Electron-owned stdout pipes were rejected: they cannot survive Electron exit, and they provide no safe way for the next shell to discover and authenticate to the old host. Redirecting raw DSH output straight to the log was also rejected because the startup line contains the process credential.

Stopping and auto-resuming sessions was rejected for ordinary restarts because it interrupts in-flight tools and spends another model turn. Preserving a host across runtime updates was rejected because launch settings and loaded code may be incompatible.

## Process model

### Supervisor

Add a standalone `shell/src/host-process.js` supervisor. It:

- starts DSH with the existing bundled Node, arguments, environment, working directory, and remote-access flags;
- acquires an atomic lifetime lock and publishes a `starting` owner record with a random owner nonce before spawning DSH, so two racing shells cannot both launch a supervisor and an unrecorded DSH is never intentional;
- owns DSH stdout/stderr pipes, applies the existing token redaction, and appends output to the existing log;
- adds the DSH PID/start-time identity immediately after spawn, parses the existing readiness line, then atomically changes the record to `ready` with the tokenized loopback URL;
- records the schema version, owner nonce, supervisor and DSH PIDs plus Linux `/proc` start-time tokens, app version, runtime identity, and a fingerprint of launch-affecting settings;
- passes the owner nonce to the DSH child in its environment, providing a last-resort identity check for the narrow window between spawn and recording that child;
- removes only its own state record and terminates the remaining process group if DSH exits;
- handles termination by waiting for DSH and cleaning up, while the existing external grace-period kill remains the final backstop.

The supervisor is detached and has ignored stdin/stdout/stderr, so it does not depend on Electron after startup. Packaged builds run it with the existing bundled plain Node and ship the self-contained supervisor script as an `extraResources` file outside ASAR. Electron's `runAsNode` fuse remains disabled. Development and tests use the same plain-Node entry from the checkout.

The lifetime lock uses an atomic directory claim containing a complete owner record, including the supervisor PID/start-time token and owner nonce. A contender for a live lock waits for the existing connection record instead of starting DSH. A stale lock is moved aside by an ownership-checked atomic rename before removal, so only one contender can reclaim it. Lock and connection cleanup verify the same owner identity and nonce. This coordinates DSH Linux shells; it does not attempt to exclude an unrelated user-run DSH CLI process.

### Connection state and attachment

`shell/src/host.js` remains the seam for ensuring, attaching, and stopping hosts. Its public operations hide lock acquisition, state-file validation, readiness polling, process identity, and process-group cleanup from `main.js`. A racing `startHost` may therefore return an attached existing supervisor rather than a new ChildProcess.

On launch, Electron reads `host.json` before starting anything:

- Missing or malformed connection state is never by itself authorization to spawn. The lifetime lock decides whether a new supervisor may start; malformed state under a live lock is an error, while a verified stale lock may be reclaimed.
- A live lock without a ready connection record means startup is still in progress; wait within the existing readiness deadline rather than starting another host.
- A live state record must match both the PID and `/proc` start-time token before Electron attaches or sends a signal. PID existence alone is insufficient.
- The URL must retain the existing loopback and token validation. The token is stored only in mode-0600 records under the mode-0700 `host/` state subdirectory and is never logged. Pre-existing state paths must be owned by this uid and have the expected non-symlink type and restrictive mode; creation modes alone are insufficient.
- Add the computed `host/` state subdirectory to the existing secret-path fence, respecting `XDG_STATE_HOME`. Both file tools and sandboxed commands must refuse access to launch-token and owner records. Keep the redacted `dsh.log` outside that private subdirectory so existing log diagnostics remain available.
- A live host is attached even when its app/runtime/settings identity is stale. Starting a second writer is never the fallback. The stale identity instead triggers the mandatory restart-when-idle flow through the main-process `HostClient`; the old web page is not loaded.
- The record names the launching shell's Electron `userData` directory, where the single-instance lock lives. A shell with a different one (same state directory, different config directory) is refused rather than attached, because any attached shell stops the host when it quits. Records without the field predate it and still attach.
- State creation and removal are atomic and ownership-checked so an old supervisor cannot delete a newer host's record.

A started host retains ChildProcess exit handling. An attached host uses a bounded liveness monitor based on the same PID/start-time identity. Both paths converge on the existing unexpected-stop dialog and cleanup. Shutdown records and validates the supervisor and DSH identities where available, keeps the SIGTERM-to-SIGKILL deadline until the whole PGID is gone, and also escalates when the direct supervisor has already exited. A stale record without a validated live owner or group member is never signalled.

### Interrupted startup and supervisor loss

The `starting`/`ready` record is also the recovery protocol:

- If the supervisor dies but the recorded DSH identity remains live, do not adopt that DSH as a healthy host: its logging owner is gone. Keep the lock, use `HostClient` for the running-session check, and require the same local drain-or-interrupt recovery flow before stopping the verified old PGID, reclaiming the lock, and starting a replacement.
- If both recorded processes are gone, inspect the PGID too: reclaim only when the whole group is empty. Surviving grandchildren must be tied to the recorded owner before cleanup; an unidentifiable live group blocks replacement as ambiguous.
- If a `starting` record lacks a DSH identity, inspect only the recorded PGID for the expected DSH command and owner nonce. A validated child follows the orphaned-DSH recovery above. If the PGID is gone, the lock is stale; if a live group cannot be tied back to this owner, block automatic startup and report the ambiguous state rather than signalling it or starting another writer.
- A live supervisor with a missing or malformed connection record may still be starting. Wait only within the readiness deadline. After that, offer **Retry**, **Stop previous host and restart**, and **Quit**. Stop is destructive, warns that running-task state is unknown when no usable launch URL exists, stops the validated PGID, and only then permits replacement. Retry never spawns a second host.

### Authenticated running-session checks

Add a small main-process `HostClient` keyed by the host's tokenized launch URL. It exchanges the process token once for the browser Cookie, retains that Cookie in memory, and calls the same `api/session/list` RPC as the current renderer script. It retries the token exchange only when authentication expires and never logs either credential.

Activity checks expose `idle`, `busy`, or `unknown`, with titles when busy. The legacy restart coordinator may retain fail-open behavior only for an already-open compatible page. Every no-page stale/orphan/startup-recovery path uses strict activity semantics: `unknown` never becomes idle and never triggers automatic replacement. It permits Retry, background Quit, or an explicitly labelled destructive Stop. Explicit Quit uses the same checked/unchecked distinction. This removes the renderer as a prerequisite for knowing whether work is active and lets a stuck or reloading page coexist with a safe Quit decision. The existing renderer script remains unchanged for browser-side tests.

## User-visible behavior

### Ordinary Restart

A new **Restart** menu action calls `app.relaunch()` and marks this quit as preserving the host. It does not ask about running sessions because their processes are untouched. The new shell attaches to the same URL and host supervisor.

### Quit

Interactive Quit paths share one quit coordinator to prevent duplicate dialogs:

- No running sessions: stop the host and quit without a dialog.
- Running sessions: show their titles as the restart dialog does, with **Quit and keep tasks running** as the safe default, **Stop tasks and quit**, and **Cancel**. Escape cancels.
- If the running-session check fails while a host exists, show the same choices with an explicit “could not check” warning rather than assuming the host is idle.

Keeping tasks running exits only Electron. There is no tray after exit; the next DSH launch reconnects, allowing the user to watch or stop the work. Stop and Cancel have their stated effects. Concurrent Quit requests join the same prompt.

Signals and session logout remain destructive and non-interactive: they stop the process group rather than leaving a background host during logout. Closing the window with a tray still only hides it.

### Host replacement

Update and settings restarts initiated by an already open compatible page continue through `createRestartCoordinator`. They stop the old supervisor and start a new one only when idle or after explicit **Restart now**. The compatible old UI remains usable while draining: as with the existing coordinator, starting more work extends the wait.

A stale identity found at startup is different: never load the old page, because an upgrade may already have replaced its on-disk frontend assets. Attach only the process and `HostClient`, show a small local waiting window rather than a cross-version web UI, and run the non-cancellable strict restart-when-idle choice there. Work already running may finish; new turns cannot be started through that old UI. The pending title, local waiting view, and **Restart now** action make the wait visible. An unknown activity result offers Retry or destructive Stop, never an automatic restart. Choosing background Quit during that wait is allowed and repeats the upgrade flow on the next launch. The new web page loads only from the replacement host.

Profile creation/repair moves behind the new-host path. A newly started shell discovers and attaches before `ensureProfile()` may write, so attaching an old host cannot trigger an uncoordinated plugin reload in it. A required replacement runs profile repair only after the old host has stopped and immediately before the new supervisor starts.

If attachment finds a live supervisor but the page cannot connect, Retry reattaches and never spawns another host. The existing log and Quit actions remain available; a destructive Quit warns if the authenticated running-task check also fails.

## Causal map

- **Restart → preserve-on-quit → relaunch → read valid state → attach:** existing turns and tool processes continue unchanged.
- **Quit and keep tasks running → preserve-on-quit without relaunch → next launch attaches:** work continues without a tray or second host.
- **Stop tasks and quit / logout → stop supervisor group → remove owned state:** DSH, MCP servers, and commands receive the existing graceful-then-forced stop.
- **Update/settings/stale identity → query running sessions → wait or explicit interruption → stop old group → start new supervisor:** no incompatible host replacement occurs behind the user's back; a stale startup uses only the local waiting view, never a new client against the old Host.
- **Supervisor/DSH unexpected exit → owned state removal → shell liveness notification → existing restart error:** the next launch does not attach to stale state.
- **Supervisor SIGKILL → starting/ready owner record survives → validate DSH or fail closed → drain/stop old PGID → reclaim lock:** a dead logging owner never causes an automatic second writer.
- **Two shells race for no ready state → one atomic lifetime-lock winner starts DSH → losers wait and attach:** no second DSH Linux supervisor or writer starts.
- **Attach upgraded shell → defer profile repair → drain or explicit interruption → stop old host → repair profile → start new host:** the old runtime is not mutated before its coordinated replacement.

## Assumptions to verify

- The launch token remains valid for the life of the DSH process and can authenticate the replacement Electron browser session. The installed Token documentation says it is a process token retained across plugin reloads and exchanged for a 30-day browser Cookie.
- The token-minted browser Cookie authenticates a main-process `api/session/list` POST with a same-origin `Origin` header, just as it does the renderer request.
- DSH readiness remains the existing `dsh web:` line and remote-access parsing behavior.
- The supervisor and all DSH descendants remain in its process group, so signalling the supervisor PID as a PGID cleans up the full tree.
- The self-contained supervisor outside ASAR needs only Node built-ins and the existing bundled plain Node; packaging must preserve the disabled `runAsNode` fuse.

## Verification

- Extend host integration tests to prove starting/ready ownership, token redaction, private atomic state including pre-existing paths, PID-reuse rejection, attach/detach, identity mismatch handling, racing-start exclusion, and full process-group cleanup through an attached handle. Include a SIGTERM-ignoring grandchild and a supervisor that dies before its DSH child.
- Test `HostClient` token exchange, Cookie reuse and renewal, RPC validation, and failure results with a local fake server.
- Extend secret-path unit/integration tests to prove the default and `XDG_STATE_HOME` host-state directories are refused by file tools and masked from shell commands without hiding `dsh.log`.
- Unit-test the quit coordinator for idle, active, unknown, preserve, stop, cancel, and concurrent-request behavior without mocking the host internals.
- Unit-test strict no-page recovery so `unknown` never drains or restarts automatically, and test that dead recorded processes do not permit lock reclamation while their PGID still has members.
- Keep the existing restart-coordinator tests unchanged except for the running-session result adapter.
- Add lifecycle wiring tests proving that attachment precedes profile repair and that profile repair runs only on the new-host path.
- Add a desktop end-to-end test beside the existing running-turn test. Start a held turn, cancel an explicit Quit, invoke the real production Restart action, reattach over the stable debugging port, and prove the Electron PID changes while the host PID, origin, session ID, and tool-process PID remain unchanged. Release the tool and require the original final answer without a continuation request.
- Drive native menu actions and dialog choices through an opt-in Electron main-process Inspector in the test harness, invoking menu item IDs rather than adding production UI test hooks. Because `app.relaunch()` invalidates the original launcher handle, cleanup must rediscover the current Electron main PID through the stable debugging port and retain the recorded host PID as a backstop; it must not rely on the original child handle or leave a relaunched shell behind.
- Exercise the packaged plain-Node supervisor entry through the existing package/end-to-end path, assert the packaging config ships it outside ASAR with `runAsNode: false` intact, then run the focused shell tests and the complete `npm test` suite.
