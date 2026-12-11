# Cursor subagent and account status

## Intent

Let a DSH for Linux user with an existing Cursor subscription delegate coding tasks to Cursor without copying credentials or buying a separate API key. Make the integration visible and diagnosable from a native Agent accounts window.

## Goals

- Reuse an installed, already authenticated `cursor-agent` through `cursor-agent acp`.
- Add a distinct `subagent_cursor` tool to Build, Review and Debug without changing the main model or existing subagent tools.
- Show Cursor executable and authentication status in a native window opened from the DSH application menu and tray.
- Let the user enable or disable Cursor delegation and run a read-only ACP smoke test.
- Link to Cursor's account usage page; do not display subscription percentages or reset dates.
- Keep the official DSH web application unmodified.

## Non-goals and anti-goals

- No Cursor selection as DSH's main LLM provider.
- No Claude, Antigravity or generic account framework in this version.
- No personal subscription-percentage meter, private endpoint scraping, credential-file reading or token extraction.
- No automatic approval of Cursor edits or shell commands. The first version forces Cursor's documented read-only Ask mode with `--mode ask` and also uses ACP permission policy `reject` as defense in depth; a task that needs Agent mode or permission must explain that limitation.
- No persistent Cursor chat or follow-up messaging; DSH ACP children are one-shot delegations.
- No commit, push, release or installation over the running app as part of implementation.

## Constraints

- Preserve the repository's generated-preset upgrade path and runtime pinning.
- Add `@deepseek-ai/dsh-subagent-acp` at the exact pinned DSH version, currently `0.2.2-rc.5`, as a dependency of the selected `dsh-linux-bundle` so DSH's package resolver includes it.
- The host PATH already includes `~/.local/bin`; resolve the executable by name or through the same PATH semantics rather than pinning a Cursor versioned installation path.
- Cursor child processes are not automatically confined by DSH Linux's command sandbox or hidden-path list. Never claim otherwise.
- Each Cursor run uses a temporary permission-only `CURSOR_CONFIG_DIR` with an empty allowlist and Shell/Write denies, plus `--disable-project-configs`. No credential is copied; the real CLI login was verified with this isolation.
- The adapter runs under DSH's pinned `process.execPath`, not whichever `node` is on PATH.
- Cursor's documented CLI exposes account status, while the documented usage APIs do not establish a supported personal remaining-pool meter.
- Existing sessions keep their preset revision; verification of the new tool requires a new DSH session or a fresh headless test agent.

## Approaches

1. **Profile-only bundle:** quickest personal setup, but manual installation and no integrated account UI. Rejected because the requested result is a maintained product feature.
2. **Built into dsh-linux, split between bundle and Electron shell:** selected. The bundle owns the ACP provider and generated tool declarations; the shell owns discovery, authentication status, settings and the native window.
3. **Patch the DSH web UI for an Orca-style popup:** rejected because it couples the client to upstream DOM and layout details.

## Design

### Runtime and Host composition

Add the ACP backend to `dsh-linux-bundle`'s dependency closure so npm installs it and DSH resolves it. Register one Host provider named `cursor` in `bundle/cordis.patch.yml` with permission `reject` and an empty explicit environment overlay. The provider launches a Cursor-specific ACP adapter with the shell-resolved Cursor executable. The adapter starts `cursor-agent --mode ask acp`, then explicitly calls `session/set_mode` to Ask before returning each new session; the CLI flag alone was tested and found insufficient because Cursor ACP otherwise starts in Agent mode. The adapter fails closed if Ask is unavailable: it closes a session whose setup fails, tracks verified Ask sessions, rejects prompts after any non-Ask update, and drops custom extension methods/notifications instead of creating a side channel. Permission requests are forwarded to DSH unchanged.

Delegation is opt-in: absent, false or invalid settings leave it disabled, including for existing users with an authenticated CLI. The provider is disabled unless the Electron shell supplies a Cursor executable path after finding the binary and reading that setting. The shell supplies the absolute executable path through a dedicated environment variable; this avoids activating a broken provider when the binary is absent. The Cursor CLI still owns credential storage and authentication.

### Generated presets

Extend `bundle/scripts/gen-presets.mjs`, not the generated YAML by hand. For each generated mode, add one `@deepseek-ai/dsh-tool-subagent` row to the existing delegation group with provider `cursor` and tool name `subagent_cursor`. Do not enable model selection or discovery on this instance; external ACP providers do not support DSH route selection and the existing spawn tool owns discovery.

The provider and permission policy are identical across modes in v1. Review mode's own read-only guarantees remain. Cursor runs in Ask mode with project configs disabled and an isolated empty allowlist; ACP permission requests are rejected. A system-prompt section tells the parent model to use Cursor for research/review only and ordinary subagents for implementation. The upgrade pipeline updates the ACP pin alongside the DSH pin. Disabling delegation remains possible when Cursor is signed out or status is unavailable.

### Agent accounts window

Add a small native BrowserWindow using the existing locked-down Electron patterns: sandboxed renderer, context isolation, no Node integration, and an IPC surface restricted to that window. Reuse the setup visual language where practical.

The window shows only:

- Cursor found/not found.
- Signed in/signed out/status unavailable.
- A delegation enabled checkbox, initially off.
- A read-only Ask-mode **Test delegation** action with bounded running, success and failure text.
- **Open Cursor usage**, opening `https://cursor.com/dashboard/spending` in the system browser.

The same action is available as **Agent accounts…** in the application DSH menu and tray. Enabling delegation asks for a host restart through the existing restart coordinator because Host rows and generated presets are read at boot. Status reads have a timeout and never include credential values.

### Smoke test

The test action spawns the Cursor-specific ACP adapter, performs ACP initialize, creates a session in a harmless temporary directory after the adapter explicitly selects Ask mode, verifies that the session reports Ask mode, sends a prompt requiring a fixed text response and no tools, rejects every permission request, collects committed assistant text with a deadline, and closes the process and temporary directory. It proves Cursor ACP and existing CLI authentication, not DSH preset wiring; the latter is covered by composition tests and an end-to-end test with a fake ACP agent.

There is no minimum Cursor version claim. Discovery and status are capability-based: a binary without JSON status support shows an actionable status error, while ACP incompatibility is reported by the bounded smoke test and delegation error text. The locally verified version is recorded only as test evidence, not baked into product logic.

### Feedback loops

- Unit-test executable discovery, bounded status parsing, settings behavior and the account window's action plumbing.
- Regenerate presets and test that Build, Review and Debug each contain exactly one `subagent_cursor` row bound to provider `cursor`, with no model-selection fields.
- Dump the composed profile and verify the provider's complete config and disabled behavior.
- Run an end-to-end DSH test with a fake ACP server proving that `subagent_cursor` reaches Cursor's command and returns its final text while permission requests are rejected.
- Run focused tests first, then `npm test`.
- If the real Cursor CLI is available and authenticated, run one read-only ACP smoke test and label its result separately from the fake-agent end-to-end test.

## Builder decisions

Use the smallest native window implementation that matches existing setup code; do not refactor unrelated setup or menu code. Keep the settings shape Cursor-specific until a second external agent is actually added. If the direct ACP smoke test would require duplicating substantial protocol machinery, use the already pinned ACP SDK from the runtime rather than adding another dependency.
