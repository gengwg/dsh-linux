# GitLab connector through glab

## Intent

Let DSH Linux use the host's existing `glab` login for agent GitLab tools. The
current built-in GitLab connector uses GitLab's remote MCP endpoint and a
separate fine-grained token; it is enabled for this user but disconnected.

## Goals

- Add an explicit `gitlabTransport` choice: `remote` preserves the current
  behavior, while `glab` starts `glab mcp serve`.
- Keep the server name `gitlab`, so tools remain `mcp__gitlab__…` and existing
  GitLab skills do not need a second integration.
- Reuse `gitlabHost` as `GITLAB_HOST` for the `glab` transport; do not read,
  copy, or expose the CLI's credentials.
- Load the approximately 200–226 `glab` tools on demand rather than putting every
  schema in every model request.
- Preserve fail-closed connector approvals: known remote reads stay free,
  known safe `glab` reads stay free, and writes or ambiguous tools ask.

## Non-goals

- Do not change GitLab credentials or run GitLab writes during setup or tests.
- Do not expose the agent's sandboxed shell to the host `glab` login.
- Do not build a second GitLab namespace or replace GitLab's remote MCP server
  for users who still select it.
- Do not make the global connector inherit each session's repository. Callers
  must name projects explicitly with `glab`'s `-R` flag or API paths.

## Constraints and assumptions

- `glab mcp serve` is experimental in the installed glab 1.115.0. A probe
  verified that it starts and lists 200 tools; its names differ from GitLab's
  remote MCP tool names. GitLab removed the command in 1.131.0; 1.130.0 is the
  last supporting release. The `glab` transport is therefore a compatibility
  option, while remote MCP remains the default and supported upstream path.
  See `docs/superpowers/upstream/glab-connector-references.md`.
- The MCP server runs in DSH's unsandboxed Host process. The CLI, not the agent
  shell, owns authentication.
- `glab` does not advertise safe commands with `readOnlyHint`, so the existing
  name-based approval policy needs an explicit safe-read list and an exception
  for `mcp__gitlab__load_tools`.
- The Host must find `glab`. `DSH_LINUX_GLAB` may override the executable;
  otherwise the connector uses `glab` from `PATH`.

## Approaches

1. **Selected: add a transport to the existing connector.** This keeps one
   GitLab integration and preserves remote MCP as a compatibility fallback.
2. Add a separate `glab` connector and namespace. Rejected because it duplicates
   tools and forces aliases into skills and approval rules.
3. Replace remote MCP unconditionally. Rejected because it would break users
   who rely on the fine-grained-token connector or do not have `glab` installed.

## Design

- `plugins/src/context.js` builds either the existing streamable-HTTP config or
  a stdio config `{ command, args: ['mcp', 'serve'], env: { GITLAB_HOST },
  toolLoading: 'on-demand' }`. Invalid or absent transport values retain the
  remote behavior. The `glab` config omits `GITLAB_HOST` when no override is
  set and does not reference `GITLAB_MCP_TOKEN`.
- Its child env also sets `GLAB_CHECK_UPDATE=false`,
  `GLAB_SHOW_WHATS_NEW=false`, and `GLAB_SEND_TELEMETRY=false`, preventing
  output noise in MCP results and a usage POST for each tool call.
- The setup UI offers the transport choice. Applying setup validates tokens
  only for remote MCP; choosing `glab` probes `glab mcp serve --help` and then
  enables the connector without creating or rotating a token. Unsupported glab
  versions fail before any settings or credentials are written.
- `plugins/src/connector-approvals.js` adds the on-demand loader and a bounded
  list of `glab` read-only tools. The review covers positionals and flags as
  well as command names: flag-like positionals and unreviewed flags ask, while
  only explicitly read-only flags pass. `glab_auth_status` can print tokens and
  CI lint/compile can read and upload Host files, so they ask like generic
  `glab_api`, downloads, local repository changes, and every write. No verb-only
  rule declares a `glab_*` command safe.
- Unit tests cover both transports, host forwarding, absence of token
  references in `glab` mode, setup behavior, and approval decisions. A local
  MCP handshake lists tools without calling the GitLab API. The normal focused
  suites and then `npm test` close the feedback loop.

## Affected paths

Setup choice → `settings.json` → `connectorServers()` → Host MCP client →
`mcp__gitlab__*` tools → connector approval policy. Changing the transport
changes tool names, which feeds back into approval classification and tool
loading; those two policies ship in the same change to avoid a connector that
starts but cannot be used safely.
