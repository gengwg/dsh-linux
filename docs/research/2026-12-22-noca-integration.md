# NOCA integration with dsh-linux

Checked 2026-12-22 against the dsh-linux pin `@deepseek-ai/dsh@0.3.0-rc.4` (`runtime/package.json`) and the upstream source at tag [`dsh-v0.3.0-rc.4`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4). Claims are cited; unverified ones are marked.

The question is whether NVIDIA NOCA (NVIDIA-Labs Open Computer Agent) can be used in dsh-linux, and whether we can write a DSH plugin for it.

> **Implementation update (2026-12-22).** An opt-in adapter is now implemented in the standalone [`dsh-noca`](https://github.com/gengwg/dsh-noca) package and loaded by dsh-linux (disabled unless `settings.json` has `noca`). It was verified end to end against a NOCA main build and a containerised X11 target. The platform limits below still apply to NOCA v0.0.1 and to machines without an X11 target; the adapter does not install NOCA. See [Implementation update](#implementation-update).

## Short answer

NOCA is usable on Linux, but it is not a drop-in dsh-linux feature yet. The only release, v0.0.1, has `noca sandbox link` failing on Linux operators (issues #68, #90); the fix is merged to main (#104) as of 2026-12-22 but not released. NOCA's Linux visual controllers also require X11, while this host's session is Wayland. The practical path is a later NOCA release or a main build with an X11 VM target.

An integration is possible without changing NOCA: NOCA ships a local-agent skill (`noca-cli`) that teaches an agent to drive its CLI (native, Lite and resource commands), and DSH already loads skills from `~/.claude/skills` and `~/.agents/skills`. A DSH plugin is also feasible, but it would be an opt-in tool adapter around NOCA's Lite CLI, not a bundled integration and not a native CUA provider. It is not ready to ship: NOCA's Linux fix is unreleased, the browser/terminal controllers bind 0.0.0.0 (#100), and a direct controller client has no managed external-client credential flow yet (#98).

## What NOCA is and its modes

NOCA provides a CLI, agent runtime, and three target-side controllers for computer-use automation ([official docs](https://docs.nvidia.com/noca/docs/overview)):

- **CLI**: Manages agent sandboxes through OpenShell, registers target machines, configures model routing, and starts/inspects tasks
- **Controllers**: Computer (HTTPS 8000), Browser (HTTPS 8001), Terminal (HTTPS 8002) exposing authenticated APIs on target machines
- **Three modes**:
  - **Native**: NOCA agent plans and executes autonomously using configured model routes
  - **Codex**: Codex runs through sandbox task runner using Responses API route
  - **Lite**: Local coding agent or operator interprets observations and chooses each controller request via `task session`, `task view`, `task send`

Lite mode does not require a NOCA model route, making it suitable for integration with external agents like DSH ([CLI guide](https://docs.nvidia.com/noca/docs/docs)).

## Platform and version blockers

### Current blockers (verified)

1. **Sandbox linking fails on Linux**: `noca sandbox link` fails on Linux operators due to secure credential delivery (issues [#68](https://github.com/NVIDIA/NOCA/issues/68), [#90](https://github.com/NVIDIA/NOCA/issues/90)). PR [#104](https://github.com/NVIDIA/NOCA/pull/104) fixes this but was only merged to main on 2026-12-22, not yet released.

2. **X11 requirement**: NOCA target Linux visual controller requires X11 and fails closed on Wayland, even with XWayland (issue [#81](https://github.com/NVIDIA/NOCA/issues/81)). Current host session is Wayland (`XDG_SESSION_TYPE=wayland`).

3. **Only v0.0.1 released**: NOCA v0.0.1 (2026-12-16) is the only release. No newer release contains the Linux sandbox link fix.

### Requirements (from [official docs](https://docs.nvidia.com/noca/docs/quickstart/requirements))

- Docker CLI and Linux container engine
- systemd user manager
- cosign for image verification
- secret-service/systemd-creds
- Image pulls from registry

These were not tested in this environment; `noca gateway start`/sandbox not run here.

## DSH integration options and tradeoffs

### Option 1: Skill-only approach (lowest effort)

**Mechanism**: Install NOCA's local-agent skill to `~/.claude/skills/noca-cli` (also `~/.codex/skills`, `~/.agents/skills`). DSH already loads `~/.claude/skills` and `~/.agents/skills`.

**Feasibility**: Works as an instructions-only integration. DSH loads these directories as ordinary skills, and the model can run `noca` through Bash. The limitation is the Bash tool's text-only result, not skill loading.

**Limitations**:
- DSH's Bash tool is text-only; NOCA `noca task view` returns JSON containing a base64 `screenshot`. Viewing it requires decoding the payload into a host file and loading that with DSH's `read_image`; a plugin could return an image attachment directly.
- The session needs host access to Docker and the systemd user manager, so this path fits DSH's Auto/full-access mode, not its command sandbox.
- Session and `state_id` management are left to the model; accidental replay of a stale `state_id` is possible.

### Option 2: Lite CLI plugin (moderate effort)

**Mechanism**: DSH plugin wraps NOCA's Lite CLI commands (`task session`, `task view`, `task send`) via `ctx.tools.register(defineTool(...))`.

**Feasibility**: Technically possible as opt-in external integration.

**Tradeoffs**:
- Pro: could return proper image attachments and manage session state.
- Con: requires NOCA CLI installed and configured.
- Con: browser and terminal controllers bind 0.0.0.0 (#100); the computer controller can be restricted to loopback.
- Con: a direct controller client has no managed external-client credential flow yet; it would use the standalone TLS/token files (#98).
- Con: the DSH plugin would need its own `tools/pre-execute` approval policy for every mutating route; Lite records requests but does not approve them.

### Option 3: NOCA MCP server (not available)

**Mechanism**: Use NOCA as MCP server to expose controllers to DSH.

**Feasibility**: Not available. NOCA has no MCP server exposing its controllers to other agents; its MCP support is for NOCA consuming MCP servers ([issue #97](https://github.com/NVIDIA/NOCA/issues/97) open for MCP desktop observations). Writing our own MCP bridge is the same work as Option 2 with an extra process, unless reuse outside DSH is a goal.

### Option 4: Native task delegation (high effort)

**Mechanism**: DSH delegates tasks to NOCA's native agent mode.

**Feasibility**: Possible but complex. Requires full NOCA setup with model routing, and DSH would act as a higher-level orchestrator.

**Tradeoffs**:
- Pro: leverages NOCA's full capabilities.
- Con: complex setup and credential management.
- Con: two agent systems to manage.
- Con: unclear value over direct Lite mode.

### Option 5: CUA provider (upstream-level project)

**Mechanism**: Implement NOCA as a CUA (Computer Use Agent) provider for DSH.

**Feasibility**: Large upstream-level project. DSH 0.3.0-rc.4 Computer Use supports only macOS and Windows; no Linux provider exists. NOCA is not a CUA driver and has no MCP server, so it doesn't fit DSH's experimental CUA-driver-MCP provider pattern.

## Fit against repo rules

[`AGENTS.md`](../../AGENTS.md) "Plugins, connectors and security" / "Development" are the binding constraints.
This table assesses listing NOCA itself as a curated plugin. The implemented adapter is first-party and requires an externally installed NOCA, so it remains off unless the user configures it.

| Rule | NOCA integration |
|------|------------------|
| Official / first-party preferred | Pass: NVIDIA's official project |
| License MIT / Apache-2.0 / BSD | Pass: Apache-2.0 |
| Exact version pin | Blocked: v0.0.1 only; Linux fix not released |
| Commit within 60 days | Pass: active development |
| No install scripts unless allow-listed | Fail: NOCA's installer is external and not managed by DSH's plugin gate |
| Capabilities reviewed | Fail: not reviewed |
| Read-only by default; writes via connector-approvals | Fail unless the plugin adds an approval policy; NOCA exposes desktop, browser and terminal writes |
| Loopback-only listener | Fail: browser/terminal controllers bind 0.0.0.0 (#100) |
| Prefer upstream | No upstream DSH plugin exists |
| Lite approvals/evidence controls | Fail: Lite does not perform the native agent's controls |

## Initial recommendation (superseded by the implementation below)

**Do not bundle or ship an NOCA integration now.** For a local experiment, the shortest path is NOCA's skill (not a DSH plugin) once the Linux fix is in a release. The combination of:
1. Broken Linux sandbox linking in current release
2. X11 requirement conflicting with Wayland host
3. Security posture conflicts (0.0.0.0 binding)
4. No supported external-client credential flow
5. No Linux CUA provider in DSH

...makes this integration premature for dsh-linux, though a private experiment on an X11 VM target is reasonable.

**If revisited later**, wait for:
- NOCA release containing PR #104 (Linux sandbox link fix)
- Wayland support or X11 VM target setup
- Configurable listener addresses (#100)
- Scoped controller credentials for external clients (#98)
- DSH Linux CUA provider development

## What was and wasn't tested

**Verified**:
- NOCA documentation, release, pull requests and issues reviewed
- NOCA v0.0.1 Linux archive checksum verified; `/tmp/noca-test/noca version` prints 0.0.1; `noca agent-skill install --dry-run --agent claude` resolves `~/.claude/skills/noca-cli`
- Current host session type is Wayland; Docker 29.10.2 is running and the systemd user manager answers; NOCA was not installed during the initial research (it was set up later for the implementation)
- DSH plugin structure and skill loading mechanisms
- DSH Computer Use platform support (macOS/Windows only)

**Not tested**:
- NOCA v0.0.1 itself (the release has the Linux link failure; implementation used a main build at `72b4370`)
- NOCA Secure Linux target deployment (the container's systemd did not materialize `LoadCredential`; the test build used file-backed VM credentials)
- Native NOCA agent tasks and the browser controller
- Text-only model routes for `noca_view`
- NOCA MCP or external-client credentials (issues #97 and #98 remain open)

## Implementation update

**What was built.** The standalone [`dsh-noca`](https://github.com/gengwg/dsh-noca) package is an opt-in NOCA Lite adapter, consumed by dsh-linux through `bundle/cordis.patch.yml` only when `settings.json` has a valid `noca` object (absent or `enabled: false` leaves the row disabled). Settings live in `settings.cjs` (`nocaSettings`/`nocaConfig`); `noca` takes `sandbox` (required) and `command` (default `noca`; `~` expands). The plugin exposes:

| Tool | Effect |
|------|--------|
| `noca_view` | Captures the target desktop through `noca task view`; stores the PNG in DSH attachment storage and returns it as an image plus `state_id` and dimensions |
| `noca_tools` | Lists NOCA's allowed controller routes for the sandbox with method, path, mutating flag and description |
| `noca_request` | Sends one Lite request via `noca task send`; only catalog routes with `mutating: false` run without asking |
| `noca_session` | Starts (idempotently), inspects, or terminates the Lite session; `noca_view`/`noca_request` auto-start one |

**Safety choices.** The approval policy is driven by NOCA's own `sandbox tools` catalog read fresh for every request, and a request is allowed without asking only when every catalog route that could match it is available and non-mutating; this avoids relying on cached classifications or catalog order where NOCA's router might pick another match. Mutating routes, unavailable routes, unknown routes, and requests made while the catalog cannot be read all return an `ask` from `tools/pre-execute` with the service, method, path, route name, head/tail previews of params and body (with omission counts), and a `request=sha256:…` digest of the full request. The reason stays under session-allow's 10,000-character limit, and the digest makes session-allow remember only that exact request. `noca_view` and `noca_request` start a Lite session when none is running; this is a local session-lifecycle side effect, not target input, and is documented on the tools. Terminating the shared Lite session through `noca_session` also asks; status and idempotent start do not. Malformed paths, params that look like CLI options, missing/malformed params, oversized params, invalid timeouts and bodies over 64 KiB are denied before prompting. Paths are restricted to 1,024 characters from characters NOCA's route templates can match; there is no shell interpolation. The configured `command` must be a bare PATH name or an absolute path, so a project-local relative path cannot be executed. `noca_request` refuses direct `GET /screenshot/` and points to `noca_view`. Viewing a screenshot needs attachment storage; `noca_view` checks for it before running any NOCA command. Screenshot base64 is validated and decoded bytes are capped at 20,000,000 before saving. Session, view and request CLI calls are serialized per plugin process; route-catalog reads run independently. Outputs are bounded, and the model never gets a generic shell or raw controller credentials. The plugin trusts NOCA's `mutating` flag; it does not re-audit controller side effects.

**Live verification (2026-12-22).** Against NOCA `main` at `72b4370` (PR #104) and a containerised Ubuntu 24.04 target with Xvfb/openbox/xterm/Chrome:

- `noca sandbox link` succeeded after the Linux link fix; `task view` returned a 1280×800 PNG and `state_id`; `task send` mouse click, keyboard type and Enter created `/tmp/noca-desktop-canary`; terminal execute returned `NOCA-LITE-OK`.
- Headless DSH with a scripted image-capable model exposed all four tools, received the screenshot as an image attachment (normalized to WebP), executed a read route (`GET /command/working-directory`), and left the NOCA request count unchanged when a mutating route was refused by the missing approval channel in headless mode.
- The desktop app showed the approval card for `terminal POST /command/execute` with the exact command payload; pressing Enter ran it, created `/tmp/noca-dsh-approved` in the target, and the session finished normally.

**Test and environment caveat.** The target used NOCA's BYOVM path with a test-only NOCA build that kept VM credentials file-backed because this container's systemd did not materialize `LoadCredential` (plain and encrypted both failed). The real secure Linux target deployment remains untested here. NOCA v0.0.1 itself still fails on Linux; this was only verified on the main build with PR #104. Native NOCA tasks, the browser controller, and NOCA MCP were not exercised.

**Test coverage.** `plugins/test/noca.test.js` covers settings, route matching, overlapping-route ambiguity, validation, approval decisions and request fingerprints, session-termination approval, no-shell invocation, failure paths, auto-session, route discovery, screenshot attachment and tool registration. `test/e2e/noca.test.mjs` runs real headless DSH with a fake NOCA CLI: tools reach the model, the view becomes an image, a read route runs, a mutating route and session termination never reach the CLI without an approval channel, and no NOCA tools appear without settings. Both pass, and `PATH="$PWD/vendor/x64/node/bin:$PATH" npm run test:unit` passes (the system's Node 22 cannot parse the repo's existing `using` declaration in `plugins/src/recap.js`; use the vendored Node 24).

## Industry context (checked 2026-12-22)

- **CoreWeave Sandboxes** publishes a [computer-use sandbox tutorial](https://docs.coreweave.com/products/sandboxes/tutorials/computer-use): a disposable Linux desktop in a sandbox, a controller that sends screenshots to a model and applies returned actions, and independent server-side verification of the outcome. CoreWeave's [Forge announcement](https://www.coreweave.com/blog/coreweave-forge-turn-ai-iteration-into-compounding-improvement) lists Sandboxes as generally available. This matches the isolated-target model used here.
- **NVIDIA NemoClaw** merged [PR #15480](https://github.com/NVIDIA/NemoClaw/pull/15480), observing a NOCA desktop from an external agent with a visual observation token and OpenShell allowing only `GET /accessibility/windows`, explicitly noting that native MCP tools wait on NOCA #97. That is the closest public NOCA integration: narrow, route-scoped access through the agent's own sandbox rather than granting the whole controller.
- **OpenAI Operator** lets a user take over the remote browser and asks for takeover at sensitive steps such as sign-in, payment details, or CAPTCHAs ([product announcement](https://openai.com/index/introducing-operator/)).
- **Anthropic** argues for containment over relying on per-action approval, because approval prompts are fallible ([How we contain Claude across products](https://www.anthropic.com/research/how-we-contain-claude)). The adapter therefore keeps the target separate, exposes only NOCA's catalog routes, and still requires approval for every mutating route.

## Concrete next steps (follow-up; items 3–4 are now implemented)

1. **Wait for a NOCA release containing #104**, or evaluate a main build; verify `noca sandbox link` on Linux first
2. **Set up an X11 target** (a Multipass VM is the documented path; the host's Wayland session is not a target)
3. **Configure the adapter** with `"noca": { "sandbox": "<name>", "command": "<path-to-noca-built-with-#104>" }` in `~/.config/dsh-linux/settings.json`
4. **Monitor upstream** for external-client credentials (#98), MCP observations (#97), configurable listeners (#100), and Wayland support (#81)

## References

- [NOCA Official Documentation](https://docs.nvidia.com/noca/)
- [NOCA GitHub Repository](https://github.com/NVIDIA/NOCA)
- [NOCA v0.0.1 Release](https://github.com/NVIDIA/NOCA/releases/tag/v0.0.1)
- [Issue #68: Linux sandbox link credential write denied](https://github.com/NVIDIA/NOCA/issues/68)
- [Issue #90: Linux VPS sandbox credential delivery failed](https://github.com/NVIDIA/NOCA/issues/90)
- [PR #104: Fix Linux sandbox linking](https://github.com/NVIDIA/NOCA/pull/104)
- [Issue #81: Wayland capture and input backend](https://github.com/NVIDIA/NOCA/issues/81)
- [Issue #97: MCP desktop observations](https://github.com/NVIDIA/NOCA/issues/97)
- [Issue #98: Scoped controller credentials for external clients](https://github.com/NVIDIA/NOCA/issues/98)
- [Issue #100: Configurable listener address](https://github.com/NVIDIA/NOCA/issues/100)
- [DSH Computer Use subsystem](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/subsystems/computer-use.md)
