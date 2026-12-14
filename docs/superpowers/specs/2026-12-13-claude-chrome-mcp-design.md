# Claude in Chrome MCP integration

Date: 2026-12-13
Status: approved by the user on 2026-12-13

## Intent

Add an experimental, default-off dsh-linux integration that lets a DSH agent use
the user's existing Chromium browser and login state through Claude in Chrome.
This is an interim alternative while upstream considers first-party Sidebar
Browser automation (deepseek-ai/deepseek-harness#15546).

The proposed transport already exists. Against Claude Code 2.1.346, a read-only
MCP handshake with `claude --claude-in-chrome-mcp` returned serverInfo
`Claude in Chrome 1.0.0` and 20 browser tools. No browser action was attempted
during that probe. `claude --chrome mcp serve` is a different, general-purpose
Claude Code server and is not this integration.

## Evidence and current state

- [Claude's Chrome documentation](https://code.claude.com/docs/en/chrome.md)
  requires a supported Chromium browser, Claude in Chrome 1.0.36 or later,
  Claude Code, and a direct Anthropic plan. API-key/long-lived-token and
  third-party-provider authentication do not enable the integration.
- OpenCode exposes generic local MCP servers; it does not contain a special
  Claude-in-Chrome implementation. Its
  [local MCP documentation](https://opencode.ai/docs/mcp-servers.md#local)
  describes the same stdio configuration shape DSH can use.
- Installed DSH 0.3.0-rc.1 already provides `@deepseek-ai/dsh-mcp-client` and
  dsh-linux already has an MCP approval hook in
  `plugins/src/connector-approvals.js`.
- The 20 discovered tools carry no MCP read/write annotations. Our policy must
  classify them by name and arguments, including nested batch actions.
- DSH 0.3.0-rc.1 has no MCP elicitation handler. Claude's extension and MCP
  server may request site permission interactively. The live gate later reached a
  separate manual Claude site-permission prompt, not an elicitation request.
- During the initial read-only probe, before the live gate:
  `list_connected_browsers` returned one local browser marked `inUse`, while a
  new MCP Session's `tabs_context_mcp` with `createIfEmpty: false` returned no
  owned tab group. No tab was created or changed during that probe, and these
  calls did not require elicitation. The later navigation evidence is in
  Verification below.
- [Anomaly Browse](https://github.com/anomalyco/browse) explicitly supports DSH
  through `browse mcp`. It is a fallback with a different extension and relay,
  not part of this design.

## Goals

1. Let the agent read and operate an existing browser through direct DSH tools.
2. Make enablement explicit and keep the integration disabled by default.
3. Allow ordinary page reads while requiring one-shot approval for consequential
   actions and denying arbitrary JavaScript by default.
4. Reuse the existing dsh-linux plugin, shell-discovery, approval, and test
   patterns without adding dependencies or vendoring Claude.
5. Verify the complete path, including denial before execution and the unknown
   site-permission flow, before reporting the feature as working.

## Non-goals and anti-goals

- No changes to upstream DSH, OpenCode, Claude Code, or the Chrome extension.
- No new browser, extension, Sidebar UI, custom clone, or native-messaging
  protocol implementation.
- No nested Claude agent through ACP; DSH calls browser tools directly.
- No vendored Claude binary, account credentials, or automatic Claude updates.
- No arbitrary JavaScript by default, persistent approval cache, or claim that
  browser actions are confined by DSH Linux's command sandbox.
- No multi-Session isolation guarantee in this version. The initial supported
  use is one active DSH Session at a time; Claude owns its MCP tab group.
- No second implementation using Browse unless this design cannot pass its live
  approval-flow gate.

## Approaches considered

### A. Direct MCP bundle (chosen)

Launch the local Claude CLI with `--claude-in-chrome-mcp` through DSH's MCP
client and apply a browser-specific approval policy. This is the smallest path
and matches the user's requested Claude-in-Chrome behavior. Its dedicated flag
is undocumented and may change, so compatibility checks and an escape hatch are
required.

### B. Anomaly Browse

Use Browse's supported DSH MCP entry. It has pairing, tab ownership, handoffs,
and guardrails, but requires a different extension and relay and is not Claude
in Chrome. Keep it as the fallback rather than building both.

### C. Delegate to Claude Code with `--chrome`

Use the documented interactive-session feature through ACP. This gives the
parent only a child agent's final answer, pays for another agent context, and
requires auto-answering child permission requests. It is not direct browser
control and was rejected for this version.

## Configuration and composition

The feature is controlled by `claudeChrome: false` in dsh-linux's
`settings.json`. Setting it to `true` is the opt-in; no native Agent accounts UI
is added in this version.

1. A small `shell/src/claude-chrome.js`, following the existing Cursor CLI
   discovery pattern, finds an executable `claude` using the desktop user's PATH
   and home-local bin directory. Relative PATH entries are rejected so the MCP
   command is always absolute. It does not inspect Claude credentials.
2. `shell/src/main.js` sets `DSH_LINUX_CLAUDE_CHROME` to the absolute executable
   path only when the setting is enabled and discovery succeeds. Otherwise the
   value is empty.
3. The connector-approvals plugin starts `@deepseek-ai/dsh-mcp-client` only when
   that value is nonempty, with:
   - `serverName: dsh-claude-chrome`, distinct from legacy imported namespaces
   - `transport: stdio`
   - the discovered absolute `command`
   - `args: ['--claude-in-chrome-mcp']`
   - eager tool loading so policy sees the complete catalog
   - bounded startup and tool-call timeouts
   - `failOnStartupError: true` when explicitly enabled
   - `reconnect: { enabled: false }`, so a failed browser connection is not
     automatically retried as though it were an expired HTTP session
4. The host identity includes `extra.DSH_LINUX_CLAUDE_CHROME`, so changing the
   setting or executable path marks a preserved host stale instead of silently
   reusing the old configuration.
   Browser registration shares the approval plugin's lifecycle: disabling
   `dsh-linux-connector-approvals` leaves no MCP process or browser tools.
5. No Claude credential is copied into the patch or child environment. The MCP
   process uses the user's own Claude installation and account, outside DSH
   Linux's command sandbox, as other MCP servers already do.

The supported composition is experimental and single-Session. The Host-level
insert creates one MCP process per Host, shared by all its Sessions. A new DSH
Session or ordinary shell Restart (Ctrl+Alt+R) does not reload that process.
With reconnect disabled, failed tools remain unavailable until the user Quits
and chooses to stop background work, then relaunches. Another Session does not see the first Session's tabs and may fail
with an outside-current-group error. A later upstream or custom Session-owned
provider can add per-Agent processes and exclusive tab ownership if
multi-Session use becomes a requirement.

## Approval policy

Extend `plugins/src/connector-approvals.js` with one server-specific evaluator
rather than adding a competing pre-execute hook. The exact
`mcp__dsh-claude-chrome__` server prefix selects this evaluator; hashed or
lookalike names do not inherit its decisions.

The evaluator returns `pass`, `ask`, or `deny`. A guard enforces denials before
execution, while the existing pre-execute path presents one-shot approval
requests with a bounded argument preview. Unknown or future tools default to
`ask`.

JavaScript denials use the exact reason `Claude in Chrome JavaScript is
disabled by dsh-linux policy`, allowing end-to-end tests to distinguish the new
guard from a generic headless approval denial or an MCP schema error.

| Tool or condition | Default decision |
| --- | --- |
| `read_page`, `find`, `get_page_text`, `list_connected_browsers` | `pass` |
| `tabs_context_mcp` with `createIfEmpty: true` | `ask` |
| Other `tabs_context_mcp` calls | `pass` |
| `read_console_messages`, `read_network_requests` with `clear: true` | `ask` |
| Other console/network reads | `pass` |
| `computer` with `action: "screenshot"` and no disk-save request | `pass` |
| Other `computer` actions, including screenshots saved to disk | `ask` |
| `javascript_tool`, `browser_repl`, `shortcuts_execute` | `deny` |
| `browser_batch` | Recursively evaluate every action; any denial wins, otherwise any ask wins, and only an entirely read-only batch passes |
| `navigate` and other consequential browser calls | `ask` |
| Every other discovered or future tool | `ask` |

A configuration flag `chromeJavascript` on the `dsh-linux-connector-approvals`
plugin defaults to `false`. Setting it to `true` changes JavaScript evaluation
and future code-running tools from `deny` to `ask`; they never become a silent
pass. Batches containing them follow the same rule. Malformed or unexpected
batch shapes, including an empty `actions` array, ask rather than bypassing
review. The approval reason names the nested actions requiring approval before
the truncated JSON preview, including unknown tools and malformed actions by
name.

The flag is plugin configuration, not a `settings.json` key. A user
`cordis.patch.yml` row can opt in while preserving the row's other config keys:

```yaml
- id: dsh-linux-connector-approvals
  config:
    chromeJavascript: true
```

Users must log in, solve CAPTCHAs, and provide credentials manually in Chrome.
The agent must not send passwords, one-time codes, or other secrets through
form, keyboard, JavaScript, upload, or approval-preview arguments.

This is a usage constraint, not a claim of secret detection or redaction.
Generic text, form values, and paths can contain secrets without a reliable
marker, and approval previews may display those arguments. The integration does
not attempt to infer which values are credentials. Any masking by Claude or the
extension is additional protection, not a DSH security boundary.

## Causal map

```text
claudeChrome setting
  -> shell CLI discovery and environment gate
  -> MCP row activation
  -> Claude stdio MCP process
  -> 20 DSH tools offered to the model
  -> exact-name and argument policy
       -> pass: read-only MCP call
       -> ask: user approves one call, then MCP call
       -> deny: no MCP call reaches Claude
    -> Claude extension/site-permission flow (live-gate outcome below)
  -> browser action or page data
  -> result returned to the DSH model
```

Web content is untrusted input to the model and can push back toward
consequential browser actions; the approval and denial branches are the
balancing controls. Claude upgrades are another feedback path: the discovery
contract must be rechecked rather than assuming the flag or schemas remain
stable.

## Live gate: elicitation and site permissions

Tool discovery alone is not success. Before enabling the feature in the shipped
composition, run a manual smoke test against a local test page and a previously
unused test origin:

1. Complete Claude's documented first-run Chrome setup and connect the
   extension. Record the Claude and extension versions without reading account
   tokens.
2. Verify `list_connected_browsers` and a read-only `tabs_context_mcp` call.
3. Navigate with explicit DSH approval, read the expected page text, and take an
   in-memory screenshot.
4. Observe whether Claude handles site permission in the extension or sends MCP
   elicitation to DSH. DSH approves the tool call while Claude's small Chrome
   window approves the site; both may be needed on a fresh site. Keep Chrome
   visible; if Claude's prompt times out, click Allow and retry. Do not bypass
   that site-permission boundary through another browser tool. Follow
   [Claude's connection troubleshooting](
   https://code.claude.com/docs/en/chrome#troubleshooting) to reconnect the
   extension.
5. Verify denied JavaScript and a batch containing JavaScript produce no page
   mutation and no corresponding call at the MCP server.

If the browser calls complete, document the exact permission behavior and ship
the default-off integration. If DSH must answer elicitation for the basic flow,
stop and review either a small elicitation-capable adapter or the Browse
fallback with the user. Do not claim a working integration or merge a merely
discovered tool list.

## Implementation scope

Expected files, using the smallest change consistent with existing patterns:

- `shell/src/claude-chrome.js` and `shell/test/claude-chrome.test.js`: CLI
  discovery and enablement.
- `shell/src/main.js`: environment handoff only.
- `bundle/cordis.patch.yml` and the appropriate bundle test: gated MCP row.
- `plugins/src/connector-approvals.js` and
  `plugins/test/connector-approvals.test.js`: exact browser policy, including
  nested batches and denial before execution.
- `README.md`: prerequisites, opt-in setting, permission model, tested version,
  single-Session limit, sandbox boundary, and recovery when the extension is
  disconnected.

`scripts/dev-install.sh` copies the sources into the runtime; generated runtime
copies are not edited. No package dependency or third-party binary is added.

## Verification

Baseline before implementation: `npm test` completed on 2026-12-13 with exit
code 0 and no failures. Its final suite reported 89 passes and 2 expected skips
(OpenCode unavailable and an opt-in real Cursor delegation).

1. Run baseline and final `npm test`; inspect failures rather than weakening
   tests.
2. Unit-test every pass/ask/deny rule, `clear`, tab-group creation, disk saves,
  unknown tools, malformed batches, nested JavaScript, and future tools.
3. Test shell discovery with missing, non-executable, enabled, and disabled CLI
   cases.
4. Test that the MCP row is absent without opt-in and uses the absolute command,
   dedicated flag, eager loading, and timeouts when enabled.
5. Use an MCP fixture with faithful required schemas. Assert the Chrome-specific
   denial reason for direct and batched JavaScript, and verify that disabling
   the approval provider leaves the MCP row inactive with no fixture calls.
   This proves both denial before execution and fail-closed registration.
6. Launch the real shell with a fake CLI to prove the setting reaches the MCP
   process, inherited environment cannot enable it, and changing the setting
   replaces the preserved host identity.
7. Perform the live gate above. Account-dependent live testing is manual and is
   not a CI prerequisite; it is required before claiming the feature works.
8. Run the UI/UX review required for a new plugin-facing capability and report
   any visual checks that remain unavailable.

### Live gate outcome — 2026-12-13: passed after manual site approval

- Claude Code 2.1.346 is the checked transport and policy basis. The extension
  version was not read: the browser-profile path is protected as a credential
  location. Extension 1.0.36 or later remains a prerequisite, not a verified
  installed version.
- `CLAUDE_CONFIG_DIR=<user's Claude config directory>` selected the existing connection;
  `claude auth status` returned `loggedIn: true` and `authMethod: claude.ai`.
  No credential contents were read or copied. An isolated DSH HOME supplied
  `claudeChrome: true`; the active app settings stayed unchanged.
- Through the real Electron app, `list_connected_browsers` returned a local
  connected browser. A separate new MCP Session's
  `tabs_context_mcp(createIfEmpty:false)` initially returned no owned group.
- The real DSH approval card approved new-tab creation and navigation to a new
  loopback origin. Tab `<first-tab-id>` navigated to `http://127.0.0.1:<first-port>`.
  Tab `<second-tab-id>` navigated to `http://127.0.0.1:<second-port>`, returned the expected
  `DSH_CLAUDE_CHROME_GATE_20261213` page text, and captured a 980x1093 JPEG
  screenshot without saving it to disk. DSH retained the raw image for
  programmatic callers even though the mock model did not accept images.
- A later fresh-origin navigation for tab `<timed-out-tab-id>` returned exactly: `Error: No
  response to the Claude in Chrome permission prompt before it timed out, so
  the action was not run. The prompt opens as a small Claude window in Chrome:
  ask the user to keep Chrome visible and click Allow, then try again.` This
  is Claude's separate site-permission prompt, not MCP elicitation. It needs
  manual user approval. No unsupported-elicitation error was observed.
- On retry, the user confirmed readiness and manually clicked the small Claude
  site-permission Allow window. The real DSH navigation card was then approved
  for fresh origin `http://127.0.0.1:<retry-port>`, a new group and new tab
  `<retry-tab-id>`. The tool result confirmed navigation and the subsequent read returned
  `DSH_CLAUDE_CHROME_GATE_20261213` and `PRISTINE`. A 980x1093 JPEG screenshot
  succeeded with `save_to_disk: false`; raw image data remained available to
  programmatic callers.
- Direct `javascript_tool` returned the exact DSH policy denial, and the next
  read still returned `PRISTINE`. `browser_batch` containing the same attempted
  mutation returned the same denial, and its next read also returned
  `PRISTINE`. Thus neither denied attempt mutated the page.
- Read-only cleanup context contained only test tab `<retry-tab-id>`. Its approved close
  returned `Closed tab <retry-tab-id>. Group is now empty (auto-removed).` No
  elicitation-capable adapter was required for this flow.
- While learning the required creation sequence, the test created group
  `<test-group-id>` and extra empty tab `<extra-tab-id>`. Approved cleanup closed tab `<closed-tab-id>`.
  Closing that last owned tab ended the group; subsequent close calls were
  rejected as outside the current Session's group. Test tabs `<extra-tab-id>`, `<first-tab-id>`,
  `<second-tab-id>` and `<timed-out-tab-id>` remained for manual cleanup; no unrelated tab was
  deliberately inspected or closed.

Automated evidence on 2026-12-13: the focused real-DSH fixture denial and
disabled-provider fail-closed control both passed, and `npm run test:unit` passed (115 plugin, 28
session-navigation, and 130 shell/bundle tests). These prove the configured
transport and pre-execution JavaScript policy, not live site permission or
browsing. A later broad `npm test` was stopped at the lead's request to keep
live-gate verification focused; it did not finish and is not a passing full-suite
result.

## Delivery

Work stays on the `claude-chrome-mcp` branch. Do not commit, push, or open a PR
until the user asks. When requested, run `npm test` immediately before the PR
and report the result, following the repository's PR-only path to `main`.

## Remaining uncertainty

The tested Claude Code 2.1.346 flow needs manual Claude site approval on a
fresh origin but no MCP elicitation adapter. Recheck that behavior after Claude
or extension upgrades. The exact installed extension version remains unrecorded
because its browser-profile manifest is in a protected credential location.
