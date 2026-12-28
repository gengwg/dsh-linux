# DSH for Linux

A Linux desktop client for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh). There is now an [official Linux app](https://www.deepseek.com/harness) too, an x64 AppImage. This unofficial client is a `.deb` for Ubuntu that runs the official dsh web app, unmodified, in a desktop window and adds the defaults that make it useful on day one.

Community project, MIT + NO CLAUDE licensed (MITNC-1.0), not affiliated with DeepSeek. "DeepSeek Harness" is DeepSeek's trademark; this project follows its [brand guidelines](https://github.com/deepseek-ai/deepseek-harness/blob/master/BRAND_GUIDELINES.md).

![First run: paste one key; your CLAUDE.md, skills and MCP servers are found](docs/screenshots/first-run.png)

![Build mode: a command ran in the sandbox without asking; a connector message waits for approval with its payload shown](docs/screenshots/build-mode.png)

![Model picker favorites: the Favorite models pane lists starred models from two providers, with Manage favorites to add more](docs/screenshots/model-favorites.png)

Screenshots come from `node scripts/screenshots.mjs` (a throwaway home, a private keyring and a scripted model; it needs `xvfb-run`, `dbus-run-session`, `gnome-keyring-daemon` and `secret-tool`).

## What you get

- **One step to start.** Paste one API key (DeepSeek, OpenAI, OpenRouter or Anthropic; the provider is detected from the key; an older OpenAI `sk-…` key is read as DeepSeek, so add it as OpenAI under Models) or pick a local Ollama model. The key goes into your system keyring. A key added later under Keys and connectors keeps your default model.
- **Modes.** Build (default, with `/plan`), Review (file-edit tools off; it is told not to change anything through the shell either, which the sandbox does not enforce), Debug and Research, generated from dsh's own standard preset so they track upstream. Debug also knows which system commands work from the sandbox (`journalctl`, `systemctl status`, `df` and so on) and has a read-only `user_services` tool for your own systemd services and timers, which the sandbox cannot reach. Research answers a question from web sources with a link for every claim, so it needs no research skill of your own; web search needs a DeepSeek API key or account, and without one it says so and reads only pages it already knows or is given.
- **On-call mode, off by default.** For SREs: add `"oncall": { "hosts": ["bastion"] }` to `~/.config/dsh-linux/settings.json` and restart, and an On-call mode appears that briefs you from Grafana at the start of a shift and checks alerts against live data. Its `host_diagnostics` tool runs commands over ssh on the hosts you list, or on machines reached from them, from the app itself: the command sandbox still cannot reach `~/.ssh` or your ssh-agent. Read-only diagnostics (journalctl, dmesg -T, df, systemctl status, kubectl get/logs, crictl ps, nvidia-smi -q, cat or tail under /proc, /sys and /var/log, optionally under `sudo -n` and piped into grep, head, tail, wc, sort or uniq) run at once; any other command asks first, every time, showing the host and the exact command.
- **Remote access, off by default.** To use the app from your phone or another computer over Tailscale, add `"remoteAccess": { "port": 47123, "publicUrl": "https://<machine>.<tailnet>.ts.net/" }` to `~/.config/dsh-linux/settings.json`, run `tailscale serve --bg 47123` once, and restart. dsh still listens only on 127.0.0.1, now on that port, and Tailscale puts HTTPS in front of it. Settings > Remote connection then offers a one-time QR code to sign the other device in, and lists signed-in devices so you can sign one out. While it is on, choosing a folder uses dsh's in-app browser instead of the desktop dialog, since a remote browser could otherwise open a dialog on this screen. If the setting is invalid or its port is taken, the host log says so and the app starts without remote access. `tailscale serve` keeps forwarding while the app is closed, so on a machine others use, run `tailscale serve reset` when you are done.
- **NOCA desktop control, off by default.** The app can use [NVIDIA's NOCA](https://github.com/NVIDIA/NOCA) Lite sandbox as a computer-use backend when you add `"noca": { "sandbox": "cua-1" }` (plus `"command"` when `noca` is not on `PATH`) to `~/.config/dsh-linux/settings.json` and restart. It adds `noca_view`, `noca_tools`, `noca_session` and `noca_request`: screenshots arrive as images, read routes and status run immediately, while every mutating or uncatalogued route and session termination wait for approval showing the route and payload. `noca_view` and `noca_request` start the Lite session if none is running. It does not install NOCA, and it works only with a linked NOCA Lite sandbox and an X11 target; NOCA v0.0.1 needs a build with the Linux sandbox-link fix. See the [integration notes](docs/research/2026-12-22-noca-integration.md).
- **Worktrees and pull requests.** In a git project, tick "New worktree" before the first message and the session works on its own branch under `.agents/worktrees/`, leaving your checkout alone; the model can also start or re-enter one (`enter_worktree`). A side panel shows the session's GitHub pull requests and GitLab merge requests (those of its current or pushed branch) with checks and diffs, read through your own `gh` and `glab` logins. This is upstream's GitLab provider, which can also comment, approve and merge through your `glab` login; it serves every host `glab` (1.122 or later) is signed in to, and the `forge-gitlab` row's `hosts` adds others. This is dsh's experimental Change requests & worktrees bundle, on by default; turning it off on the Plugins page sticks.
- **Default worktree base per repository.** To start a worktree from a branch other than the checked-out one, add a `worktreeBase` map to `~/.config/dsh-linux/settings.json`:

  ```json
  {
    "worktreeBase": {
      "~/projects/dsh-linux": "main",
      "~/projects/other": "dev"
    }
  }
  ```

  Keys are repository roots (absolute or `~`); values are local branch names, or a full remote-tracking ref such as `refs/remotes/origin/main`. Ticking **New worktree** then starts from the configured branch, and the chip shows that base; picking another branch in the menu overrides it for that session. A configured branch that does not exist in the repository, or a settings key that is not an existing path, is ignored with a host-log warning. Changes apply on the next toggle without restarting. `scripts/patch-worktree-base.mjs` stops installation or upgrade if upstream changes the patched anchors; when upstream dsh lets a repository store its default worktree base, remove the plugin, patch, installer call sites and this setting together.
- **Parallel agents.** In Build, Review, Debug and Research the model can hand tasks to subagents, which run at the same time and report back. A subagent can start its own worktree, so two of them can change the same files without colliding. Agent teamwork, a shared task board the agents coordinate on, is off by default because it uses more tokens: turn it on for a session with "Enable agent teamwork" in the composer's model menu, or choose the **Teamwork** preset to start new sessions with it enabled. Build remains the default preset.
- **Model picker favorites.** Open the composer's model menu and choose **Favorite models** to see pinned favorites first, or pick **Manage favorites** to star any model from the provider-grouped catalog. Favorited rows in the composer's model list carry a `*` marker. Favorites live in `~/.config/dsh-linux/settings.json` under `modelFavorites.favorites` (at most 50 provider/model pairs) and apply to every client on the profile; the `/model` command popup keeps upstream's plain list. Remove this plugin and its settings route when upstream dsh ships pinned favorites for both pickers; the [upstream request](docs/superpowers/upstream/model-picker-favorites-request.md) records the gap.
- **Restarts keep working.** **Restart** (Ctrl+Alt+R) relaunches only the desktop shell: the host, running turns, tools and MCP servers continue, and the new shell reconnects. **Quit** with active work offers to keep it running in the background, stop it, or cancel; the next launch reconnects to background work. Updates and changed settings still replace the host only when idle or after explicit interruption. Terminal signals and session logout stop the host rather than leaving it behind. The [lifecycle references](docs/superpowers/upstream/host-lifecycle-references.md) compare this model with current public OpenCode, VS Code Remote and JetBrains Remote Development products.
- **Next-prompt suggestion, opt in.** Off by default. Turn on **Prompt suggestions** under General Settings (or set `"promptSuggestion": { "enabled": true }` in `~/.config/dsh-linux/settings.json`). After each completed turn, when the composer is empty, a gray suggestion for your next message appears; `Tab` inserts it into the draft without sending, `Esc` dismisses it, and typing hides it without replacing your text. Each suggestion is one short auxiliary request to the session's model: the browser sends only the session id, the Host reads the last few human and assistant text messages (no tool results or injected context), and the request is not written to the session log or token meter; it counts toward your provider usage. It is an extra outbound request to the same provider and sends no new data beyond the model-visible text from the main conversation. Remove this plugin when upstream dsh ships equivalent next-prompt suggestions.
- **Automatic compaction controls.** **General Settings > Chat experience > Automatic compaction** toggles automatic pressure compaction and overflow recovery independently of manual `/compact`, and edits the trigger percentage, headroom tokens, and retained recent percentage. Defaults are on, 75%, 65,536, and 16%. Saving validates the policy but never compacts the active conversation. Apply it by quitting with **Stop tasks and quit** and relaunching; ordinary Restart preserves the Host and cannot apply it. Numeric `modelPolicies` in YAML still override the shared values for matching routes. The row explains the pressure formula, why more headroom compacts earlier, and when to reduce it for a model's remaining budget. If the initial read fails, controls stay disabled until Retry succeeds rather than overwriting an unseen policy.
- **Session recap.** After each completed turn, a `recap:` line above the composer summarizes what the session is working on and what happens next. Type `/recap` to get one on demand. It uses the session's current model for one auxiliary request, does not add a turn or change history, never repeats until another turn completes, and clears when the next turn starts.
- **Provider failover, opt in.** Add ordered fallback models by source provider to `~/.dsh/cordis.patch.yml`, preserving its existing rows and every other config key on this row:

  ```yaml
  - id: agent-loop
    config:
      modelFallbacks:
        primary:
          - provider: backup
            model: backup-model
  ```

  The source provider's normal `retryPolicy` runs first, and its `retryableCodes` also decides which failures may fall back. A fallback never replays partial assistant output, aborts, authentication errors or invalid configuration. Cycles stop after each provider/model route was tried once in the step. The target is recorded through DSH's model selection, so later steps stay on it; a headless resume still reapplies the configured default and can then fall back again. `scripts/patch-model-failover.mjs` stops installation or upgrade if upstream changes the patched anchors. When an upstream release provides equivalent behavior, verify it and remove the model failover patch, its installer call sites and this local configuration path together.
- **Cursor subscription, opt in.** Install and sign in to Cursor CLI (`cursor-agent login`), then open **Agent accounts…** in the DSH menu or tray and enable delegation. Build, Review and Debug gain a `subagent_cursor` tool for one-shot tasks through Cursor's ACP interface; the main session keeps its own model. Cursor runs in read-only Ask mode with project configs disabled and an isolated empty allowlist; permission requests are rejected, so it cannot make changes or approve commands. The existing CLI login is reused without reading or copying its credentials. **Test delegation** checks that path, and **Open Cursor usage** opens your usage page. Cursor has its own tools and process boundary; it is not confined by DSH Linux's command sandbox or hidden-path list.
- **Claude in Chrome, experimental and off by default.** To use your existing Chromium browser through [Claude in Chrome](https://code.claude.com/docs/en/chrome), add this opt-in to `~/.config/dsh-linux/settings.json`, preserving its other keys, and relaunch:

  ```json
  {
    "claudeChrome": true
  }
  ```

  You need Claude Code, Claude in Chrome 1.0.36 or later, a supported Chromium browser, and a direct Claude plan signed in to Claude Code and the extension. API keys, long-lived tokens and third-party providers do not enable this integration. Complete the extension's first-run setup yourself. The transport and DSH policy were tested against Claude Code 2.1.346. A fresh-loopback gate passed navigation, page text, an in-memory screenshot, and direct/batched JavaScript denial without page mutation; no MCP elicitation adapter was needed in this test. The dedicated `--claude-in-chrome-mcp` flag is unsupported and may change. If that flag or startup fails, Chrome tools are unavailable; check the host log at `~/.local/state/dsh-linux/dsh.log` and recheck the tool catalog and policy after a Claude upgrade. The MCP process, browser and extension run outside DSH Linux's command sandbox and hidden-path protection.

  Use only one active DSH Session at a time: Claude owns its MCP tab group, and concurrent Sessions are not isolated. A second Session does not see the first Session's tabs and may fail with an outside-current-group error.

  | Browser call | DSH decision |
  |---|---|
  | Page reads, find, connected browsers, read-only tab context | Allow |
  | `navigate`; create a tab group; clear console/network history; unknown tools | Ask once |
  | Screenshots in memory | Allow |
  | Other computer actions, including saving a screenshot to disk | Ask once |
  | `javascript_tool`, `browser_repl`, `shortcuts_execute`, including inside a batch | Deny |
  | Batches | Deny if any action is denied; otherwise ask if any action asks, naming the nested actions before the payload preview |

  JavaScript and other code-running tools stay denied by default because they can act with the page's login state. The optional `chromeJavascript` setting belongs to the `dsh-linux-connector-approvals` plugin, **not** `settings.json`; it changes denial to one-shot approval, never silent execution. The same row's `browserJavascript` setting does the same for the opt-in agent-driven browser below. To change either, add this row to your user `~/.dsh/cordis.patch.yml`, preserving its existing patch rows and every other config key already on this row:

  ```yaml
  - id: dsh-linux-connector-approvals
    config:
      chromeJavascript: true
  ```

  DSH approves the individual tool call; Claude's small Chrome window separately approves the site. Both may be needed on a fresh site. Keep Chrome visible, click **Allow** in Claude's prompt, and retry if its permission prompt times out before you approve it. Log in, solve CAPTCHAs and provide credentials yourself in Chrome. Do not send passwords, one-time codes or other secrets through forms, keyboard input, JavaScript or uploads. DSH does not detect or reliably redact secrets in browser arguments or approval previews; any extension masking is not a DSH security boundary. Do not bypass an extension prompt through another browser tool: it is Claude's site-permission boundary, not a DSH approval to route around.

  The Host has one Claude MCP process shared by its Sessions. If you disable `dsh-linux-connector-approvals`, the Chrome MCP row stays inactive and its tools are unavailable. If its tools fail, reconnect the extension in Chrome, then **Quit** and choose to **stop background work** before relaunching. A new DSH Session and ordinary **Restart** (Ctrl+Alt+R) keep the existing Host and do **not** reload that MCP process; reconnection is disabled, so failed tools remain unavailable until then. See [Claude's connection troubleshooting](https://code.claude.com/docs/en/chrome#troubleshooting) for extension recovery. To turn the integration off, set `claudeChrome` to `false` and relaunch.
- **Agent-driven browser, experimental and off by default.** Add `"browserUse": true` to `~/.config/dsh-linux/settings.json` and relaunch to give sessions an isolated Chromium through DSH's upstream experimental browser-use provider (Playwright MCP), with no Claude login or extension. Use `{ "headless": false }` to watch it, and add `"executablePath"` to point at a Chromium or Chrome binary if Playwright's own Chromium is not installed. A launched browser starts with a fresh profile rather than your everyday signed-in Chrome, and each Session owns its browser. Page reads (snapshot, find, console messages, network requests, in-memory screenshots, tab list, waiting) run; navigation, clicks, typing, uploads, dialogs and other actions ask first; JavaScript and code-execution tools stay denied (`browserJavascript: true` on `dsh-linux-connector-approvals` turns denial into one-shot approval, never silent execution). The browser runs outside DSH Linux's command sandbox and hidden-path protection. Without a Chromium Playwright can launch, browser tools fail and other tools keep working. This uses experimental upstream provider packages and tool names; expect to revisit it after updates.
- **Memory that other tools share.** [Engram](https://github.com/Gentleman-Programming/engram) (MIT) is bundled and connected. opencode and Claude Code can use the same store (`engram setup opencode`). The model can also search and read this workspace's earlier sessions (dsh's Session search plugin, on for new profiles), so "what did we do last time" works without anything having been saved; each request carries its five tool definitions.
- **Your existing context.** `~/.claude/CLAUDE.md`, `~/.claude/skills` and the skills of the Claude Code plugins you have enabled, `~/.agents/skills`, global and project `.opencode/skills`, project `AGENTS.md`/`CLAUDE.md`, and, if you tick them, MCP servers from Claude Code, opencode and OpenAI Codex (`~/.codex/config.toml` or `$CODEX_HOME/config.toml`).
- **Your existing sessions.** First-run setup offers the ten most recent Claude Code, OpenCode and OpenAI Codex sessions per source; import more beside New session or through DSH menu > Import sessions…. Imports become native DSH sessions in their original project workspaces and resume with your current DSH preset and model, not the source account or model. Sources are read-only and repeated imports never overwrite or duplicate a session. Text and reasoning carry over; tool activity stays bounded, read-only transcript text. Subagents and attachments are not imported.
- **Connectors.** GitHub (read-only to start); GitLab through its hosted MCP server with a fine-grained token (the default), or through your existing `glab` login on glab 1.130 or earlier (`glab mcp serve` was removed in 1.131, so hosted MCP is the supported choice on newer versions); Grafana (Cloud or self-hosted) with a URL and a service-account token, through Grafana's own MCP server shipped in the package, with usage statistics off and its Loki and Prometheus cost guardrails on; Notion and Linear through dsh's official plugins from dsh 0.2.3. Add or change them under "Keys and connectors…" in the DSH menu or tray. A Viewer token is enough for reads; Grafana writes (dashboards, folders, silences) ask first and need an Editor token. The legacy `glab` tools load on demand; name repositories explicitly with `-R group/project` because the shared Host does not follow each Session's checkout. Every eager tool's definition goes out with every request, so Grafana starts with its core areas only (search, datasources, Prometheus, Loki, dashboards, folders, alerting, OnCall, deeplinks, the raw API, user). To pick others, set `grafanaAreas` in `~/.config/dsh-linux/settings.json`, for example `["prometheus", "loki", "dashboard", "alerting", "oncall", "incident", "tempo"]`; the list is in `plugins/src/context.js`.
- **Desktop keys.** The app adds Ctrl+N (new session), Ctrl+B (left sidebar), Ctrl+K (search sessions), Ctrl+O (add workspace), Ctrl+Alt+G (rename session), Ctrl+Alt+F (fork session), Ctrl+Shift+, (archive session), Ctrl+, (settings), Ctrl+Alt+O (open locally) and Ctrl+Alt+B (right sidebar) as DSH shortcut defaults on Linux: they work out of the box, appear in Settings > Keyboard shortcuts, and can be edited or removed there. Ctrl+Shift+A returns to the waiting approval. Unless another text field or dialog is active, a new approval takes focus once, so Enter allows once and Escape rejects without a shortcut; moving focus elsewhere does not pull it back. Alt+Up/Down moves to the previous or next session and Alt+Shift+Up/Down to the previous or next workspace, in sidebar order, without wrapping at either end. Alt+Left and Alt+Right move back and forward through visited sessions and global panels, and Backspace goes back when focus is outside a text field or terminal; history lasts for the page load, dialogs and menus suppress it, and while focus is in the composer on macOS the Alt+arrow keys stay with Option word movement. These arrow and Backspace keys are not listed under Settings, because dsh's shortcut service refuses them on Linux. The bundled `history-nav` plugin is removed when upstream ships equivalent history navigation and Linux key bindings; the Linux shortcut patch is removed when upstream declares these Linux Web defaults itself, tracked by the [upstream request](docs/superpowers/upstream/linux-shortcut-defaults-request.md). Typing while focus is outside a text field (on a session row, say) goes into the message box. A Chinese input method loses the first letter that way, so if you type Chinese, turn off **Typing goes to the message box** in the DSH or tray menu. Ctrl+V and Ctrl+Shift+V paste into the message box from outside a text field either way. Ctrl+= zooms in like Ctrl+Shift+=.
- **Movable dialogs.** Drag Settings, Shortcuts, and other modal dialogs by their top header to move them aside while still reading the conversation behind them. Buttons, inputs and scrollable content keep their normal pointer behavior, the dialog stays inside the window and is clamped when the window resizes, and each open starts centered again. Settings can also be resized by dragging its edges or corners, and keeps that size until the app restarts. The bundled `dialog-drag` plugin is removed when upstream ships movable and resizable dialogs; the [upstream request](docs/superpowers/upstream/movable-dialogs-request.md) records the gap.
- **Active workspaces first.** The sidebar's **Last updated** mode sorts Workspaces by their newest Session prompt or steer; **Workspace Tree** sorts siblings without changing their hierarchy. Dragging a Workspace selects **Manual** and preserves the durable order. This removable local patch tracks [upstream Discussion #15783](https://github.com/deepseek-ai/deepseek-harness/discussions/15783): after upstream ships equivalent behavior, remove the Workspace activity patch and its installer hooks rather than keeping two implementations.
- **Side requests stay with your model.** Session titles, Timeline reports and translations use the session's own model and provider. Upstream dsh 0.4.0 sends them to DeepSeek Flash whenever a DeepSeek login or key exists; to choose that, or another model, for one of these tasks, set it on the matching page under **Plugins**.
- **Move Sessions between Workspaces.** In grouped or Workspace Tree view, drag an inactive Session onto another Workspace to move it there and change its future working directory. The Session's history and original header stay intact; active work is refused, and the assignment survives restart. When upstream provides equivalent drag-and-drop and durable membership, verify it and remove the Session move patch and its installer hooks.
- **The Claude Code and Codex plugins follow upgrades.** dsh's two subagent plugins accept only the dsh release they were published with. After an app upgrade the first start installs the matching version from npm and loads it, without holding up the app. If that fails, or another plugin you enabled does not load, a notice names it and the next start tries again. Third-party plugins and local links are never changed.
- **Folded Workspaces show pending work.** A folded Workspace row shows the same warning dot and compact label as a Session row when a visible Session or nested Workspace inside it awaits approval, plan review, or an answer. Upstream documents the missing folded-group indicator as a known limitation; when upstream aggregates pending interaction into collapsed groups, verify it and remove the folded Workspace pending patch, its installer hooks, and its tests.
- **Auto review by default, experimental.** Fresh root sessions use Auto: the current model reviews every supported native tool call and PTC inner call, allowed calls run with full host access and no command sandbox, and denied calls ask first. Auto can wrongly allow or deny an action and uses extra tokens. Switch a session to **Workspace Write** to restore the sandbox, or disable `dsh-linux-default-auto` in `~/.dsh/cordis.patch.yml` to use upstream defaults for future sessions. Resumed sessions and delegated children keep their own policies.
- **Remember an approval for this session.** Every rememberable tool approval card has a **Remember my choice** checkbox. Left unchecked, **Allow** grants only the current call. Checked, the choice (allow or reject) is reused for matching asks in the same Session: a connector tool is matched by its tool name, and any other tool by the identical call: the same arguments, working directory and ask reason (only asks with a non-empty reason can be remembered). A different command always asks again, so a remembered shell approval never becomes blanket permission for `bash`; it does still cover a command such as `sh run.sh` after `run.sh` has changed. Grants stay in memory, are dropped when the Session ends, and are not written to disk. When upstream exposes session-scoped remember for tool approvals, verify it and remove the `dsh-linux-session-allow` plugin, its client chain entry, README wording and tests together.
- **Sandbox and connector guardrails.** In **Workspace Write**, commands run in dsh's sandbox without prompts. That sandbox only fences writes, so credential locations (`~/.ssh`, `~/.gnupg`, keyrings, `pass`, the gh, glab, gcloud and AWS logins, `.netrc`, `.git-credentials`, `.npmrc`, the MCP tokens in `~/.claude.json`, opencode's config and Codex's config and auth under `$CODEX_HOME` or `~/.codex`, browser profiles, dsh's own key files) are hidden from every command and refused to the file tools, and commands cannot reach your session bus (and through it the keyring) or your ssh-agent; `~/.kube` stays readable for Debug, and `hiddenPaths` in settings.json adds more (`["~/.kube"]`). Commands still have the network, and MCP servers and plugins are not confined. A connector action that writes outside the machine (send, post, create, delete) asks first and shows what it will send. Chromium's sandbox is always on. dsh's feedback upload (which sends the session to DeepSeek when you rate a reply) is off, and its product analytics only run in the official desktop app.
- **Cheap upgrades.** dsh is pinned and every new upstream release goes through an automated pipeline before it ships.
- **Merge checks with teeth.** The severity check waits for the AI review of the pull request's head to finish. Unresolved High or Medium review findings block merging; Low findings are allowed. The base-only check can be rerun after findings are resolved.

dsh is a developer preview without a security audit (see its [SAFETY.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md)). This client reduces risk; it does not make dsh safe to point at anything you cannot afford to lose.

## Install (Ubuntu 24.04 or newer)

Download both files for the same version from [GitHub Releases](https://github.com/gengwg/dsh-linux/releases), or run `gh release download v<version> -R gengwg/dsh-linux -p '*.deb' -p SHA256SUMS --clobber`. Then verify and install:

```sh
sha256sum -c SHA256SUMS
sudo apt install ./dsh-linux_<version>_amd64.deb
dsh-linux        # or "DSH for Linux" in the app grid
```

The package installs to `/opt/dsh-linux` with its own Node, dsh and Engram, and an AppArmor profile so Chromium's sandbox works on Ubuntu 24.04+. Settings live in `~/.config/dsh-linux/settings.json`, the dsh profile in `~/.dsh/profiles/linux`, logs in `~/.local/state/dsh-linux/dsh.log`. Change keys and connectors later from the tray icon or the DSH menu.

## In the official app (experimental)

The bundle and plugins also load in DeepSeek's own Linux app. From a checkout, after `npm run setup`:

```sh
scripts/pack-bundle.mjs                 # prints the path of the packed bundle
# start the official app once, quit it, then:
dsh plugin --profile desktop add file:<that path>
```

`dsh` here is the official app's own command (**Manage dsh Command…** in its menu). Pack again for each new minor dsh release. The app then finds `engram`, `mcp-grafana`, `cursor-agent` and `claude` in `~/.local/bin` or on `PATH`, keeps keys in the keyring when one answers, and reads the same `settings.json`. API keys are shared with this client; sign-ins such as DeepSeek, Slack or Notion are not, so sign in once in each app.

Not included: first-run setup, Restart that keeps the host running, remote access, and everything that comes from the `scripts/patch-*.mjs` patches. Use one app at a time: both would act on the schedules in `~/.dsh`.

The AppImage turns Chromium's sandbox off where unprivileged user namespaces are restricted, as on Ubuntu 24.04 and later ([upstream report](https://github.com/deepseek-ai/deepseek-harness/discussions/16844)). `scripts/official-app.sh install` keeps it on: it checks the release against DeepSeek's published checksum, unpacks it into `/opt`, and adds an AppArmor profile for it. It asks for `sudo`. An app installed this way does not update itself, so run it again for a new release; `status` tells you when there is one and `uninstall` removes it.

## Layout

| Path | What it is |
|---|---|
| `shell/` | Electron app: starts `dsh` on loopback, first-run setup, tray, packaging config |
| `bundle/` | dsh bundle: our rows over `dsh-base` + `dsh-web-app`; `generated/presets.patch.yml` is derived from upstream |
| `plugins/` | dsh plugins: context import and connectors, connector approvals, keyring credentials, mode tool policy, Debug's `user_services`, GitLab merge requests, shared settings, model favorites, prompt suggestions, session recap, and default worktree base |
| `runtime/` | the pinned upstream dsh plus the bundle and plugins, exactly as shipped |
| `packaging/` | third-party sources with checksums, curated plugin list and the plugin index generated from it, icons |
| `pipeline/` | upgrade pipeline and its systemd timer |
| `test/` | end-to-end tests: headless dsh, the desktop app over CDP, fresh-Ubuntu container runs |

## Develop

```sh
npm run setup        # fetch Node + Engram (checksum-verified), install runtime, Electron
npm start            # run from the checkout (no Chromium sandbox: the dev Electron has no root-owned helper)
PATH="$PWD/vendor/$(node -p process.arch)/node/bin:$PATH" npm test   # unit + end-to-end (Node 24; needs xvfb-run, gnome-keyring, secret-tool)
npm run build        # dist/dsh-linux_<version>_amd64.deb
npm run test:ubuntu  # install the .deb in fresh Ubuntu 26.04 and 24.04 containers and run the suites
```

After changing `bundle/` or `plugins/`, run `scripts/dev-install.sh` to copy them into `runtime/`.

## Upgrades

The temporary rendered-Markdown source Copy action in `plugins/src/client.js` stays across routine version bumps. Remove it only after verifying that the installed official release includes equivalent behavior from [Discussion #15550](https://github.com/deepseek-ai/deepseek-harness/discussions/15550).

Automatic-compaction settings use dsh-linux-specific route and slot IDs and generated expressions, never upstream source patches. Preset generation preserves existing upstream compaction config and fails if the nested rows move. When [Discussion #16006](https://github.com/deepseek-ai/deepseek-harness/discussions/16006) or a later upstream release provides equivalent UI, verify it and remove the local row, route, generated expressions, and this documentation together; existing `settings.json` files need no migration.

`node pipeline/upgrade.mjs --channel stable|edge|next [--build] [--apply]` takes the newest dsh on npm (`latest` for stable, `alpha` for edge, `next` for release candidates) and, in a scratch copy of the repo: installs it with the vendored Node and npm, verifies npm registry signatures, regenerates the presets, checks that dsh's compatibility preflight still rejects an incompatible plugin, tries each curated plugin, regenerates `packaging/plugin-index.json`, runs every end-to-end suite under `test/e2e` (headless, then desktop; a group where no test passed fails, and a pass reports its skipped tests), and builds a `.deb` into `dist/<channel>/`. The index keeps the versions admitted before and adds only the curated versions that just passed dsh's preflight; a failed or unexpected candidate is never added, and the candidate dsh's own validator checks the whole document before it is written. It lists the upstream upgrade guides between the two versions for a human to read. Nothing in the checkout changes unless every candidate check passed and `--apply` was given; applying copies the generated index with the pins. Applying also synchronizes `runtime/node_modules` and the generated presets with the new lockfile; if that final installation fails, the report says the pins changed but synchronization failed. Reports go to `~/.local/state/dsh-linux-pipeline/`.

A candidate that already passed is not tested again unless you pass `--force`; failures are retried on the next run.

To run it unattended on an always-on build host, give it a user of its own. Each new dsh release runs unreviewed in the tests, and as a separate user it cannot read your home (kubeconfigs, SSH keys, cloud CLIs) or reach your keyring:

```sh
sudo sh pipeline/systemd/setup-build-user.sh dshbuild   # creates the user and enables linger
```

Then, as `dshbuild`, clone the repo to `~/projects/dsh-linux` (a read-only deploy key is enough) and run:

```sh
cd ~/projects/dsh-linux
node scripts/fetch-vendor.mjs                                   # pinned Node, Engram, pnpm and mcp-grafana, checksummed
PATH=$PWD/vendor/x64/node/bin:$PATH npm --prefix shell ci      # Electron and electron-builder
vendor/x64/node/bin/node shell/node_modules/electron/install.js  # Electron's binary, if npm skipped its install script
mkdir -p ~/.config/systemd/user
cp pipeline/systemd/dsh-linux-upgrade@.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now dsh-linux-upgrade@stable.timer dsh-linux-upgrade@edge.timer dsh-linux-upgrade@next.timer
```

The timers check every 6 hours, and each run first fast-forwards the checkout to the pushed branch; the three channels take turns. Built packages land in `~/projects/dsh-linux/dist/<channel>/` and reports in `~/.local/state/dsh-linux-pipeline/` of that user; `journalctl --user -u 'dsh-linux-upgrade@*'` shows each run.

To hear about results, run the watcher on your own desktop machine, with the instance name set to the host's ssh name. It checks hourly over ssh without agent forwarding and shows a desktop notice when a channel fails or stable has a new tested package, with the `scp` command to fetch it:

```sh
cp pipeline/systemd/dsh-linux-watch@.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now dsh-linux-watch@<host>.timer
```

When stable has a new tested package, the watcher also runs the real-account check on your machine, where your logins are, once per version, and shows its result as a second notice. The end-to-end suites answer GitHub, GitLab, the model and Grafana from fakes; this check asks the real services the same questions. It runs your `gh` against the candidate's own pull request lookup, which it reads from the npm tarball as text and sends only if it is that read-only query. It runs your `glab` against the GitLab provider's merge request lookup and checks the version is at least 1.122. It sends one short prompt to your default model if that is on OpenRouter, costing a fraction of a cent (other providers show as skipped), and reads one Grafana search with the stored token. Nothing else changes. Because it reads your keyring, it loads nothing from `node_modules`, and the watcher runs it only when `pipeline/live-check.mjs`, `plugins/src/settings.cjs` and `plugins/src/secret-tool.js` in `~/projects/dsh-linux` match `origin/main` byte for byte; otherwise the notice says it was skipped. The watcher itself runs whatever `pipeline/watch.mjs` that checkout holds, so keep it on `main`. GitLab needs a project to look at, kept out of this repository in `~/.config/dsh-linux/live-check.json`:

```json
{ "gitlab": { "host": "gitlab.example.com", "project": "group/app", "branch": "main" } }
```

A `github` entry of the same shape replaces the default, this repository's `main`. To run the check by hand, against the pinned release or another one: `node pipeline/live-check.mjs [--candidate <version>]`.

Also keep your ssh config from forwarding your agent to the build user; it runs unreviewed upstream code. Before any `Host <host>` block that sets `ForwardAgent yes`, add `Match originalhost <host> user dshbuild` with `ForwardAgent no`. Then close any shared connection that is still open with `ssh -O exit dshbuild@<host>`.

## Release automation

Maintainers can use **Actions → release → Run workflow** to prepare a release. The version input is optional: by default the next beta number (or patch for a stable version) is used. The workflow synchronizes the four version files, runs the full test suite, and opens a `release/v<version>` pull request with the result.

Merging that PR starts a clean build from the merged commit. CI runs the full suite and the Ubuntu 24.04/26.04 package tests, generates the release notes and checksum, and uploads the exact tested artifacts to the `release-package` artifact. The `publish` job then creates or updates the GitHub release. It runs in the `release` environment, so repository settings can require an approval before publication. Beta and RC versions are marked as prereleases.

A manually pushed `v<version>` tag follows the same build and publish path, provided all four version files match the tag. Preparation refuses a version whose tag already exists. An existing tag must point at the tested commit before its release can be updated; if it points at another commit, choose a new version rather than moving the tag. Rerunning a release updates its notes and replaces assets only after the new checks pass; it does not create a duplicate tag or release.

Release PRs must use the branch `release/v<version>` and the title `Prepare v<version>`. A PR whose branch or title lacks the expected prefix is skipped; if the branch and title versions differ, or the title is not exact, version verification fails. Preparation reuses an existing release branch, merges current `main` into it, edits an open PR for it, or opens a fresh PR when none is open. GitHub starts no review for a PR the workflow opened, so its severity check waits 25 minutes and fails: convert the PR to a draft and mark it ready again, which starts the review and a new check. If a check had already failed, rerun it once the review has finished. A retry with no version changes gets an empty `Prepare` commit when the branch would otherwise match `main`.

## Plugins

Built in: dsh's official bundles plus this repo's bundle and plugins. Every third-party binary is pinned with its owner's checksum in `packaging/sources.json`.

Conversation-following titles and Session search are on for new profiles. Existing profiles keep the selection they already have: an enabled bundle stays on, while a disabled or never-enabled one stays off. Disabling a default in Plugins is recorded and is not reversed by an upgrade. To stop all-prompts title requests on a downgrade, disable Conversation-following titles in Plugins too; downgrading the app alone does not change the profile's selection.

The first start on dsh 0.4.0 rewrites the workspace store in a form dsh 0.3 refuses, and removes tools dsh no longer has from modes you saved. The originals are kept once: `workspace.json.pre-0.4.0.bak` and `schedule.json.pre-0.4.0.bak` in `~/.dsh/storages/`, and `cordis.patch.yml.pre-0.4.0.bak` in `~/.dsh/profiles/linux/`. To go back to a release with dsh 0.3, quit the app, restore them over the current files and delete `~/.dsh/profiles/linux/.dsh-0.4.0-migrated`. Workspaces added since are lost, and dsh 0.3 cannot open a workspace session that ran a turn on 0.4.0.

To rename a session, type `/rename <title>` in the composer. A bare `/rename` asks the title model for a new title. With Conversation-following titles on, it reads your newest prompts that fit in the title model's 4 KB input, as automatic titles do; otherwise it reads your first prompt, and fails if that prompt is over 4 KB. Neither form starts a model turn.

To recap the current session, type `/recap` in the composer. The `/recap` command shows its one-line result in the conversation. After each completed turn, the same summary appears automatically as a `recap:` line above the composer. The automatic recap uses the session's current model for one auxiliary request, never repeats until another turn completes, and does not add a model turn or change history.

### Discover and DSH Linux Curated

dsh's experimental Custom plugin indexes bundle is on by default and adds a **Discover** tab to the Plugins page. On first start the app adds one index source to it, **DSH Linux Curated** (`https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json`). It is a community catalog kept by this project, not a DeepSeek product. Being listed means this project admitted the plugin; it is not a security audit and does not mean the plugin is safe. An installed plugin's host code runs with your permissions, outside the command sandbox. Every install is your choice: Discover asks first and shows the exact package, or Git repository and commit, then dsh checks compatibility, and dependency build scripts need their own approval. Nothing installs or updates by itself. A plugin installed from Discover starts switched off; turn it on with the switch on its page under Plugins > My plugins.

A plugin is admitted through `packaging/curated.json` only if it is official (published by `@deepseek-ai`) or reviewed by this project, MIT, Apache-2.0 or BSD licensed, has a commit in the last 60 days, and passes dsh's compatibility preflight in the upgrade pipeline against the pinned dsh. Official packages are listed at the version published with the pinned dsh, and the index keeps older versions that passed with earlier dsh releases. Each version carries the package's own dsh range, or the range in `packaging/curated.json`, or else only the dsh it was published with, so older versions are never offered to every dsh. A version that a new dsh refuses stays listed for older ones when its range already excludes the new dsh. Any other plugin is pinned to the full Git commit that was reviewed, and the index offers that Git source, never an npm package of the same name (the unscoped npm `dsh-agent-router` belongs to another publisher). A reviewed Git package whose build script is required can allow-list the exact pnpm `allowBuilds` key; the pipeline pre-approves only that key during preflight, and Discover still asks the user to approve the build on install. An entry whose package name or source does not match what was admitted is not published. Listed now: Notion, Linear, Agent Router, DSH IM, Cost Meter, Kubectl Guard and Advisor. DSH IM is listed until DeepSeek publishes an official chat plugin. It starts its Slack, Discord, DingTalk, WeCom, Matrix, Feishu and QQ bots open to anyone who can message them, so set each bot to allowlisted users before use; its own update panel installs newer versions this project has not reviewed. Cost Meter shows what a conversation costs under the composer, and is listed until dsh has its own cost display. It shows CNY until you choose another currency in its settings. Once switched on, with its default settings it also checks your DeepSeek balance, fetches public OpenRouter prices and a Frankfurter exchange rate, and wraps the app's network calls to meter web search. Only while the billion-context plugin is installed does it also wrap the app's process launches and rewrite that plugin's code in memory. Reading OpenCode's `auth.json` for OpenCode Go quota is off until you allow it in its settings. Kubectl Guard gates `kubectl` in bash and pwsh tool calls by kubeconfig context. Outside contexts matching its `localContexts` list it denies irreversible verbs (`delete`, `drain`, `evict`, `scale --replicas=0`, `apply --prune`, `replace --force`), asks before recoverable writes and reads that print secret values, and treats an unreadable kubeconfig as production; `kubectl config` changes and `config view --raw` ask even on local contexts, quoted mentions that are not executed stay inert, literal array flags and command -v queries are understood, and unparseable commands fail closed. After 3 consecutive kubectl denials (`haltAfterDenials`), every kubectl command is denied for the rest of that chat and its subagents, reads and local contexts included. It reads the kubeconfig locally, writes nothing by default (an optional `decisionLog` appends JSON lines), and sends nothing; model-facing messages use a per-process context pseudonym unless you turn on `showContextNames`. It gates a cooperative agent, not an adversarial one, and does not cover helm, argocd or flux. It is off until you switch it on under Plugins > My plugins; turn it on if you use Kubernetes. Advisor runs a second reviewer model over each session turn and injects advice into the main conversation, so a concern or blocker can steer the agent; it does nothing until a provider and model are configured, and Discover installs it switched off. Its build script is allow-listed for the exact reviewed commit and is approved on install.

The index changes only through `node pipeline/upgrade.mjs --apply`. A new dsh release reaches the checkout, pins and index together, only after a full run including the end-to-end checks. To regenerate the index for the current pin alone, run `node pipeline/upgrade.mjs --candidate <pinned version> --force --only-compat --apply`; with `--only-compat` any other version is refused before anything is installed.

When a plugin leaves the curated list, the next regeneration drops it from the index. That does not uninstall it from any profile; uninstall it under Plugins > My plugins.

To stop using the index, open Discover, pick **Manage index sources…** from the index menu and remove it. The app records that it made the offer (`~/.dsh/profiles/linux/.plugin-market-default.json`) and does not add the source again, also after upgrades. Sources you add yourself are kept. To drop Discover altogether, turn off Custom plugin indexes on the Plugins page; that sticks too. If the index cannot be reached, only Discover shows an error.

### Optional add-ons

Not shipped with the app. To install one that is not in DSH Linux Curated, clone it and add the directory from the app's **Plugins** page (**Add plugin**); the deb has no `dsh` command for the CLI steps in a plugin's README.

- [dsh-agent-router](https://github.com/gengwg/dsh-agent-router): picks a subagent's model when it is started, from keyword rules you write, so routine delegated work can run on a cheaper model while your session keeps its own. It routes nothing until you add rules, and never changes the model of your own prompts. Listed in DSH Linux Curated as Agent Router, so you can install it from Discover.
- [dsh-message-links](https://github.com/gengwg/dsh-message-links): turns web addresses in the messages you send into links. Masked secrets stay masked. Not in the index: its manifest does not yet accept dsh 0.3.
