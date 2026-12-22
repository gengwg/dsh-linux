# Browser connector options for dsh-linux

Checked 2026-12-22 against the dsh-linux pin `@deepseek-ai/dsh@0.3.0-rc.4` (`runtime/package.json`) and the upstream source at tag [`dsh-v0.3.0-rc.4`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4). The local `/home/gengwg/projects/deepseek-harness` checkout is older (HEAD `ce7073d`, 2026-10-30, manifests `0.2.2-alpha.2`) and is not used as evidence. Claims are cited; unverified ones are marked.

The question is what should replace, complement or retire the default-off "Claude in Chrome" connector ([`docs/superpowers/specs/2026-12-13-claude-chrome-mcp-design.md`](../superpowers/specs/2026-12-13-claude-chrome-mcp-design.md), [`plugins/src/connector-approvals.js`](../../plugins/src/connector-approvals.js) lines 411-546, [`shell/src/claude-chrome.js`](../../shell/src/claude-chrome.js)): a generic real-Chrome MCP extension, upstream first-party browser automation, or an OpenAI path.

## Short answer

- **OpenAI: no.** There is no supported OpenAI browser MCP server that DSH can spawn; a Codex-specific path would be a shim over an app-internal channel. Do not build one.
- **Upstream is the right owner, but it is not a drop-in replacement yet.** The experimental `@deepseek-ai/dsh-browser-use` providers are published at the exact dsh-linux pin (`0.3.0-rc.4`), official publisher, MIT. At `0.3.0-rc.4` they cannot drive the browser you are already signed in to: `launch` forces `--isolated` (fresh, non-persistent profile), `attach` needs a browser already exposing CDP (and since Chrome 136 that cannot be the default profile), and the provider does not expose Playwright MCP's `--extension` mode, which is the supported existing-profile path.
- **Browser MCP (`@browsermcp/mcp`) is the only credible third-party real-Chrome MCP**, and it does drive the existing logged-in Chrome through an extension. But it is community (fails "connectors: official servers only"), has broad local file read/write, and runs an out-of-band daemon. Not bundle-worthy.
- **Recommendation: keep Claude in Chrome for now** while tracking upstream. Ask on [Discussion #15546](https://github.com/deepseek-ai/deepseek-harness/discussions/15546) for Sidebar-tab control plus extension/persistent-profile support, and retire the Claude connector only when upstream delivers the existing-browser property and passes a live gate. If non-Claude browser automation is wanted sooner, adopt the upstream providers as an opt-in for fresh or CDP-attached Chromium (extra dependency, pin, policy and test work), or trial Browser MCP only as a private opt-in outside the shipped connectors.

## Option A — upstream first-party browser-use providers

### What exists at the pin

| Package | Role | Version at the pin | License | Published |
|---|---|---|---|---|
| `@deepseek-ai/dsh-browser-use` | Exclusive provider registration (`ctx.browserUse`) | `0.3.0-rc.4` (npm `next`; `latest` is `0.1.6-alpha.1`) | MIT | 2026-12-17 |
| `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` | Chromium through `@playwright/mcp@0.0.80` | `0.3.0-rc.4` (npm `next`) | MIT | 2026-12-17 |
| `@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp` | Chromium through `chrome-devtools-mcp@1.9.0` | `0.3.0-rc.4` (npm `next`) | MIT | 2026-12-17 |
| `@deepseek-ai/dsh-experimental-browser-use-stagehand-native` | Stagehand SDK with its own model | `0.3.0-rc.4` (npm `next`) | MIT | 2026-12-17 |

Sources: npm registry [`dsh-browser-use`](https://registry.npmjs.org/@deepseek-ai/dsh-browser-use), [`playwright-mcp`](https://registry.npmjs.org/@deepseek-ai/dsh-experimental-browser-use-playwright-mcp/0.3.0-rc.4), [`chrome-devtools-mcp`](https://registry.npmjs.org/@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp/0.3.0-rc.4), [`stagehand-native`](https://registry.npmjs.org/@deepseek-ai/dsh-experimental-browser-use-stagehand-native), and the upstream subsystem doc at the tag: [`docs/subsystems/browser-use.md`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/subsystems/browser-use.md). All four were published 2026-12-17 (12:16-12:17 UTC).

Caveats: these are **experimental, explicitly mounted provider plugins**, not curated official connector bundles. They are not in the installed runtime (`runtime/node_modules` ships `dsh-client-ui-sidebar-browser@0.3.0-rc.4`, which provides sidebar tabs and no model-facing browser tools, and `dsh-computer-use`), and they do not appear in the Plugins/Official catalog. The npm artifacts declare no lifecycle scripts. The `@deepseek-ai` scope makes them official-published, but the repo's curated-connector gate still has to be applied.

### Capability shape and limits

- Transport is stdio MCP: the provider starts the upstream MCP server under the current Node as a Host child; tools surface as `mcp__playwright-mcp__<tool>` or `mcp__chrome-devtools-mcp__<tool>`. Source: provider README at the tag ([Playwright](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/browser-use-playwright-mcp/README.md), ["Model Experience"](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/browser-use-chrome-devtools-mcp/README.md)).
- Two modes, both fixed per provider activation: `launch` (fresh Chromium; args `--isolated`, optionally `--headless` and `--executable-path`) and `attach` (connect to an existing CDP endpoint; Playwright uses `--cdp-endpoint`, Chrome DevTools uses `--browser-url`/`--ws-endpoint`). Config exposes only `mode`, `headless`, `executablePath`, `endpoint`, `toolCallTimeoutMs`; there is no `--extension`, persistent `user-data-dir`, or `--storage-state` option. Source: provider sources at the tag ([Playwright lines 37-41](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/browser-use-playwright-mcp/src/index.ts#L37-L41), [Chrome DevTools lines 29-34](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts#L29-L34)), README config table.
- **Attach is not "use my everyday Chrome" on Chrome 136+**: `--remote-debugging-port`/`--remote-debugging-pipe` are ignored for the default Chrome data directory; a non-default `--user-data-dir` is required ([Chrome blog, 2025-03-17](https://developer.chrome.com/blog/remote-debugging-port)). That profile would need its own sign-in. Playwright MCP's `--extension` mode connects to a running Chrome profile (Chrome/Edge only) and is the supported existing-login path ([Playwright MCP README, `--extension`](https://github.com/microsoft/playwright-mcp)), but the DSH provider does not pass it.
- Session ownership: a launched browser belongs to one live Agent/Session; `attach` reserves the browser for one Session and leaves it running on detach; a busy attachment continues without a browser and does not retry; reloading or forking a Session starts fresh browser state; startup failure rejects Session creation/resume. Source: subsystem doc at the tag, "Session ownership" and "MCP initialization".
- Screenshots need an attachment store and an image-capable model route. Chrome DevTools provider passes `--no-usage-statistics`, and "other features, including performance tools, retain their upstream behavior"; at pinned `chrome-devtools-mcp@1.9.0`, performance traces warn they may send trace URLs to Google CrUX unless `--no-performance-crux` is passed, and the provider passes no such flag ([CDM source](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts#L29), packed `chrome-devtools-mcp@1.9.0` `build/src/index.js`).
- Upstream servers: `@playwright/mcp` latest `0.0.88` released 2026-12-17, Apache-2.0 (provider pins `0.0.80`); `chrome-devtools-mcp` latest `1.17.0` released 2026-12-17, BSD-3-Clause since that release, Google Chrome DevTools team (provider pins `1.9.0`). Stagehand's native path uses its own configured model and does not fit the repo's DeepSeek/OpenRouter routing (see its README at the tag).

### How dsh-linux would adopt this

- Add `@deepseek-ai/dsh-browser-use` and one provider to [`bundle/package.json`](../../bundle/package.json) (the same place `@deepseek-ai/dsh-subagent-acp` lives, not `runtime/package.json`), then let `scripts/dev-install.sh` install them. The upgrade pipeline must also bump these pins for each candidate and pass preflight: [`pipeline/upgrade.mjs`](../../pipeline/upgrade.mjs) currently rewrites only `@deepseek-ai/dsh`, `dsh-subagent-acp` and `dsh-client-ui-primitives`, and `pipeline/lock.mjs` drops `@deepseek-ai/*` from the lock so they follow upstream.
- Mount the pair in [`bundle/cordis.patch.yml`](../../bundle/cordis.patch.yml) behind a new default-off setting (for example `browserUse: false`), because the providers are experimental and mount at most one at a time.
- Approval policy is real work, not a one-line matcher. The existing JavaScript denial is Claude-specific and gated on `DSH_LINUX_CLAUDE_CHROME`: `decideChrome` denies `CHROME_JAVASCRIPT_TOOLS` only when the server matcher selects `dsh-claude-chrome` ([`plugins/src/connector-approvals.js`](../../plugins/src/connector-approvals.js) lines 429-466). The generic classifier's `READ_VERBS` would let `browser_run_code_unsafe` pass because `run` is not a read verb (lines 361-376). A new matcher would need an explicit tool list: deny `browser_run_code_unsafe`, `browser_evaluate`, `evaluate_script` and code-execution tools by default; handle `browser_file_upload`, `browser_pdf_save`, cookie/network/localstorage mutations and `--extension`-style paths; ask for navigation/click/type; pass on snapshot/read/find/list.
- Tests must cover separate providers (positive and negative), per-Session ownership and busy attachment, startup failure/retry behavior, and denial-before-execution. The existing Claude fixture runs one Host-wide MCP process; these providers start one MCP client per live Session, so that fixture does not prove the provider works.
- **Do not retire Claude in Chrome on this basis.** The repo's "when upstream ships equivalent behavior, verify it and remove our local implementation" rule applies only once upstream can operate the already-signed-in browser (extension/persistent profile) or the Sidebar Browser is agent-controlled. Today's providers are a fresh-browser automation feature, which is complementary.

### Discussion #15546 status

[Discussion #15546, "Feature: one-click agent control for the Sidebar Browser"](https://github.com/deepseek-ai/deepseek-harness/discussions/15546) (Ideas, opened by `gengwg` on 2026-12-13) is **open, zero comments, no maintainer response** (GitHub discussions API, checked 2026-12-22). It asks for "Allow agent control" on a Sidebar Browser tab, scoped to the Session, reusing the existing browser-use providers, with an explicit grant and Disconnect/Revoke; design questions include whether the provider attaches to provider-managed Chromium or controls the Desktop webview. The compute half (providers) exists; the Sidebar-tab UX is unbuilt.

## Option B — OpenAI Codex / ChatGPT desktop Browser Use

**Verdict: not a viable DSH connector.** No supported OpenAI browser MCP server exists that dsh-linux can spawn.

- [Codex MCP docs](https://developers.openai.com/codex/mcp) describe Codex as an MCP **client** (stdio/HTTP servers, OAuth). `codex mcp-server` was deprecated 2026-08-24 and **removed 2026-09-05**: `0.153.4` still contains it ([source](https://raw.githubusercontent.com/openai/codex/rust-v0.153.4/codex-rs/cli/src/main.rs)), `0.154.0` does not, and current `0.179.0` has no such subcommand ([changelog](https://learn.chatgpt.com/docs/changelog), [removal commit](https://github.com/openai/codex/commit/531f3836a1e38ea61eaaba3dccda6711eb6c0dca)). The replacement `app-server` is "experimental and isn't supported for production workloads" and exposes Codex itself, not a browser. Note DSH's own `@deepseek-ai/dsh-subagent-codex` pins `@openai/codex@0.153.4`; that version predates the removal but still has no browser server — only Codex-as-MCP.
- Codex's Browser Use / Chrome Control is part of the ChatGPT/Codex desktop app's own channel (Chrome extension plus app access host), not a stdio MCP server. The Linux evidence is narrower than "broken on Linux": OpenAI documents a [Linux desktop preview](https://learn.chatgpt.com/docs/linux/linux-app.md); [t3code#27083](https://github.com/pingdotgg/t3code/issues/27083) reports that T3-launched external Codex sessions on Linux lacked the app's browser-use channel while in-app Linux chats worked, and it is closed (2026-10-29). Either way there is no spawnable server for DSH.
- A community bridge, [`@delicious233/codex-browser-bridge`](https://www.npmjs.com/package/@delicious233/codex-browser-bridge) (latest `3.0.8`), republishes the installed Codex browser runtime over MCP. It is not OpenAI-official, depends on the Codex desktop app, and ships a `postinstall`; it fails the repo's official-servers and no-install-scripts rules.

## Option C — third-party real-Chrome MCP servers

### Browser MCP (`@browsermcp/mcp`, browsermcp.io)

- Repo [BrowserMCP/mcp](https://github.com/BrowserMCP/mcp), Apache-2.0, 7.5k stars, latest commit on `main` 2026-12-16. Latest npm `2.5.0` published 2026-11-12. Sole listed GitHub contributor and npm maintainer: `namuorg`. The published npm `2.5.0` manifest declares no lifecycle scripts; the `prepare` build exists only in the Git source, so a Git-pinned install would need separate build review.
- Architecture: a thin stdio process starts a per-user daemon (loopback relay on 9010-9012), which talks to a Chrome MV3 extension over a signed/pairing-code WebSocket, then drives the user's tabs via Playwright `connectOverCDP` through `chrome.debugger`. Browsers: Chrome, Edge, Brave. Source: [package README](https://github.com/BrowserMCP/mcp/blob/main/packages/mcp/README.md), "Architecture".
- Tools: one `browser` tool taking command lines (`navigate`, `click`, `type`, `snapshot`, `eval`, `upload`, `download`, `pdf`, `cdp`, and so on), annotated `destructiveHint: true` (confirmed in the published `dist/daemon.js`; `readOnlyHint: false`). DSH's generic connector policy would therefore ask on every call, including reads. Per-command approval would require a dedicated evaluator that parses the command line and denies `eval`, `upload`, `download`, `pdf`, `cdp` by default.
- Local-file exposure (primary README, "Files"): uploads can read any path the user can read, and `screenshot --path`, `pdf` and `download` can overwrite any path the user can write. Its daemon runs outside DSH's command sandbox and exits ten minutes after the last client leaves; removing a DSH MCP row would not immediately stop it or revoke its browser pairing.
- Fit: passes license, pin and freshness; **fails the repo's "connectors: official servers only" rule** and would be a community Discover entry at best (reviewed, never bundled, never a connector). Defer while the upstream path is available.

### Other third-party options considered and rejected

- **Anomaly Browse** ([`anomalyco/browse`](https://github.com/anomalyco/browse), `browse mcp`): latest v0.5.1 published 2026-12-17; v0.4.0 was 2026-12-12. `browse mcp --tools plain|execute|all` lets the operator choose the exposed tool set. Already named as a fallback in the Claude-Chrome spec line 44. Community, not official; same gate as Browser MCP.
- **`take-my-browser`**, **`bopbop relay`**, **`@puxora/browserpilot`**: single-author/community real-browser MCP bridges; the first explicitly clones Codex's browser-use UX. Not official; no advantage over Browser MCP.
- **unscoped `dsh-browser-use`** (npm): forwards tasks to the Browser Use cloud API (`api.browser-use.com`), not a local real-Chrome driver; different trust model.
- **Official browser MCPs**: Playwright MCP (Microsoft, Apache-2.0) and Chrome DevTools MCP (Google, BSD-3-Clause) are mature first-party servers, but on their own they start their own/headless browser; driving an existing logged-in profile through them needs `--extension` (Playwright) or a CDP-enabled non-default profile. In DSH they are reachable only through Option A's providers, which do not expose those options at `0.3.0-rc.4`.

## Fit against the repo's rules

[`AGENTS.md`](../../AGENTS.md) "Plugins, connectors and security" / "Development" are the binding constraints.

| Rule | Option A (upstream providers) | Option B (OpenAI) | Option C (Browser MCP) |
|---|---|---|---|
| Official / first-party preferred | Official-published, but **experimental provider plugin**, not a curated connector | n/a — no server | Fail — community vendor |
| License MIT / Apache-2.0 / BSD | Pass — MIT provider; Playwright Apache-2.0; CDM BSD-3-Clause | n/a | Pass — Apache-2.0 |
| Exact version pin | Pass — `0.3.0-rc.4` matches the dsh pin; npm `next` tag | n/a | Pass — `2.5.0`, but the Chrome extension itself is store-installed and unpinned |
| Commit within 60 days | Pass — 2026-12-17 | n/a | Pass — 2026-12-16 |
| No install scripts unless allow-listed | Pass for npm artifacts — no lifecycle scripts | n/a | Pass for npm `2.5.0`; Git source has `prepare` |
| Capabilities reviewed | Pending — new approval policy and live gate needed | n/a | Pending — destructive single tool, file read/write, daemon lifecycle |
| Read-only by default; writes via connector-approvals | Needs explicit new matcher and deny list | n/a | Ask every call by default; command parser for finer control |
| Prefer upstream | Pass | n/a | Fail |
| Existing logged-in browser | **Not yet** at rc.4 (isolated launch / CDP non-default profile; no `--extension`) | n/a | Yes (user's real Chrome via extension) |
| Retires Claude in Chrome | Only once existing-browser control ships upstream | n/a | No |

## Recommendation

1. **Do not build an OpenAI connector.** There is no first-party browser MCP server; record the finding (this note; optionally a README line) so the question does not recur.
2. **Keep Claude in Chrome as the only existing-login browser connector for now.** The upstream providers at `0.3.0-rc.4` do not reproduce its core property.
3. **Track [#15546](https://github.com/deepseek-ai/deepseek-harness/discussions/15546)** and, if the owner agrees, comment asking for two things: Sidebar-tab agent control, and a Playwright `--extension` / persistent-profile attach option in the browser-use providers. That is the path to retiring the Claude-specific implementation without losing "your own browser".
4. **If non-Claude browser automation is needed sooner**, adopt the upstream providers as an opt-in for fresh or separately CDP-enabled Chromium (Option A's adoption work). Treat it as complementary automation, not as a Claude-in-Chrome replacement.
5. **Defer Browser MCP** unless the upstream path stalls and a community extension is acceptable: then pin `@browsermcp/mcp@2.5.0`, review the daemon/extension, implement command-level approval and daemon shutdown, and list it as a community Discover entry — never bundled and never a built-in connector.

## Concrete next steps for dsh-linux (if Option A is pursued)

- [ ] Add `@deepseek-ai/dsh-browser-use@0.3.0-rc.4` and `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp@0.3.0-rc.4` to `bundle/package.json`; extend `pipeline/upgrade.mjs` to rewrite those pins with the candidate and include them in preflight; verify `pipeline/lock.mjs` keeps them following upstream.
- [ ] Mount the pair in `bundle/cordis.patch.yml` behind a default-off `browserUse: false` setting (launch mode, headless).
- [ ] Add a dedicated approval policy in `plugins/src/connector-approvals.js` for `mcp__playwright-mcp__*` (and Chrome DevTools' names if that provider is added): deny `browser_run_code_unsafe`, `browser_evaluate`, `evaluate_script`; restrict uploads/downloads/PDF/cookies/network mutation; ask for navigation/click/type; pass snapshot/read/find/list.
- [ ] Add tests for separate providers, per-Session ownership, busy attach, startup failure, and denial-before-execution (not a copy of the Host-wide Claude fixture).
- [ ] Run a live gate on a fresh Chromium launched by the provider: navigation, page text, in-memory screenshot, direct and batched JavaScript denial.
- [ ] Leave `shell/src/claude-chrome.js`, the `CHROME_SERVER` block, the `claudeChrome` setting and README lines 53-84 in place until the existing-profile path exists and the gate passes.

## What could not be verified

- Whether the upstream `0.3.0-rc.4` provider packages pass dsh-linux's compatibility preflight and the live browser gate. Version and peer-dependency ranges line up; nothing was installed or run here. This is the load-bearing untested assumption for Option A.
- The complete tool lists and annotations at the pinned `@playwright/mcp@0.0.80` and `chrome-devtools-mcp@1.9.0` (spot-checked: `browser_run_code_unsafe`, `browser_evaluate`, `browser_file_upload`, `browser_pdf_save`, cookie helpers exist in Playwright's 0.0.80 package; `evaluate_script`, `upload_file`, `handle_dialog` in CDM 1.9.0). Policy must classify by tool name regardless.
- Whether the Chrome DevTools provider can be configured to pass `--no-performance-crux` (its config does not expose flags; would need an upstream change).
- The exact Chrome extension version or code for Browser MCP (Chrome Web Store install, not pinned/hash-verified).
- Any off-GitHub maintainer response on Discussion #15546.

## Implementation status (2026-12-22)

Option A was adopted as an opt-in complement, not a replacement: `bundle/cordis.patch.yml` mounts `@deepseek-ai/dsh-browser-use` and the Playwright MCP provider only when `settings.json` has `browserUse` enabled, `plugins/src/connector-approvals.js` denies JavaScript/code tools and asks for consequential browser actions, and `test/e2e/browser-use.test.mjs` covers the real provider. Claude in Chrome stays in place.
