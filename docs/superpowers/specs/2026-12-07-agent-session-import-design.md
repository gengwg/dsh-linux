# Claude Code and OpenCode Session Import Design

## Intent

Make DSH for Linux easy to adopt by bringing selected local Claude Code and OpenCode conversations into DSH as native sessions that can be opened and continued. The existing first-run window offers the import once; the same importer remains available beside New session and in the DSH menu.

## Goals

- Discover local Claude Code and OpenCode sessions without modifying either tool's data.
- Let the user choose sessions by source, title, project, and modification time.
- Offer the ten most recent sessions per detected source as the initial first-run selection; importing is visible and skippable.
- Store imported conversations through DSH's session persistence API and attach them to workspaces representing their original project directories.
- Resume imported sessions with the current DSH preset and model selection, never the source provider, account, model, limits, or agent composition.
- Make repeated imports safe. A source `(source, id)` always maps to the same DSH session ID and is never updated or overwritten.
- Share discovery, conversion, import, deduplication, and results between first-run setup and the post-setup UI.
- Discover OpenCode global and project skills in place, including flat Markdown and nested `SKILL.md` forms, in addition to the Claude and shared skills already supported.

## Non-goals

- Continuous synchronization, updating previously imported sessions, or writing back to Claude Code or OpenCode.
- Importing credentials, provider routes, source model selections, running processes, schedules, or permission grants.
- Cursor or other source adapters in this change; the adapter boundary permits later additions.
- Reading OpenCode's V2 internal database, or treating Claude Code's unversioned JSONL row shapes as a stable schema. Discovery uses public OpenCode operations; the Claude parser is tolerant and fails closed on unknown visible content.
- OpenCode HTTP skill catalogs, Console-shared skills, or OpenCode permission-rule parity.
- Claude subagent/sidechain transcripts, exact post-compaction chain reconstruction, or byte-identical provider-native history.
- Exact visual reproduction of every source-specific tool card or attachment.

## Anti-goals

- No additional popup on every application launch and no startup blocked on a large import.
- No hidden bulk import of an entire history.
- No direct writes to DSH JSONL logs that bypass `Session.create` and `sessionPersistence`.
- No duplicate sessions after retries or a crash, and no overwrite after an imported session has been continued.
- No source model request during discovery, conversion, or import.

## Constraints

- Add no dependencies. Use the repository's plain JavaScript ESM style and pinned DSH 0.2.2-rc.5 APIs.
- Source content stays local during import. It is sent to the selected DSH model only if the user later continues the imported session, like any other session history.
- Current OpenCode access uses its documented `opencode --standalone api get /api/session --param limit=<n> --param parentID=null` discovery operation and `opencode session export <id>` command with timeouts and bounded output. V1 discovery may read its JSON session index and uses `opencode export <id>` only when the V2 subcommand is genuinely absent. Claude Code access uses streaming, read-only JSONL transcript parsing with size and record bounds; it never invokes Claude or follows transcript symlinks.
- Exact Host fetch routes are owner-only under DSH's connection policy. Renderers send source IDs, never arbitrary paths; the Host revalidates every selection against fresh discovery.
- The source tools and their files remain read-only. Unsupported records or sessions are reported and do not abort unrelated imports.
- No commit, push, pull request, profile change, or change to the user's real source sessions is part of implementation.

## Approaches

### 1. Native, continuable sessions through one Host importer — selected

Source adapters produce a normalized conversation. A shared seed builder creates DSH events, `Session.create` validates them, and `sessionPersistence.create` writes them. First-run setup saves only selected source IDs; the Host processes that queue after startup. The sidebar and DSH menu call the same Host importer directly.

Trade-off: source-specific tool activity needs conservative normalization. Text and reasoning become native blocks; tool activity without a safe native equivalent becomes bounded, clearly labeled read-only transcript text rather than an executable tool call.

### 2. Read-only archives or model-generated summaries

This is cheaper and avoids DSH event conversion, but users cannot naturally continue their previous work. It also introduces an unnecessary model request and possible context loss. Rejected.

### 3. Live links or synchronization

This avoids copying but creates two writable histories and makes source format changes and resume behavior ambiguous. Rejected.

## Bounds and partial content

- Discovery returns at most 50 sessions per source. Discovery output over 10 MiB is a source-level error; it is not truncated into a misleading list.
- A Claude transcript or OpenCode export over 64 MiB, or a transcript over 50,000 records, fails that whole session as `too-large`. The importer never silently keeps only a prefix.
- Malformed JSON fails the affected session. Unsupported record types are skipped and reported as warnings; a session with no importable user turn is not created.
- Tool input and output text are capped at 32 KiB each. Truncation inserts an explicit `[truncated at 32768 bytes]` marker and adds a per-session warning. User and assistant text is not selectively truncated; the whole-session bound applies instead.

## Architecture

### Source adapters

A common discovery result contains `{ source, id, title, cwd, updatedAt }`. A selected result is resolved again at import time, preventing a renderer from substituting a path. Claude Code discovery reads documented project transcript locations. OpenCode discovery and export use the public CLI, with explicit unsupported/version errors.

Each adapter returns normalized turns containing user text and ordered assistant text, reasoning, and read-only tool transcript blocks. Claude conversion streams chronological main-thread rows only, excludes sidechains/team rows, deduplicates identical row UUIDs, rejects conflicting duplicates, and prefixes a compact summary to the next genuine user prompt instead of inventing DSH compaction events. A trailing compact summary is reported and omitted. OpenCode conversion distinguishes V1 `{ info, parts }` messages from V2 direct discriminated messages and rejects ambiguous shapes.

Empty metadata records are skipped. Unknown model-visible content fails the affected session rather than silently dropping meaning; images or other content without a safe mapping are reported the same way. The seed builder adds an empty system head, native user/assistant messages, contiguous event sequence numbers, nondecreasing times, a user-pinned title, and completed or explicit no-reply turn endings.

### Native persistence and identity

The DSH session ID is a version-5-style UUID derived from `dsh-linux-session-import\0<source>\0<source-id>`. Import creates the header with the original cwd and first event time and no source preset or model selection. Assistant source metadata uses the provenance label `dsh-linux-import`, not a Claude or OpenCode route. DSH therefore applies its current preset and model when the session is resumed.

`Session.create` validates the complete seed before `sessionPersistence.create` writes it. The write order is session flush/close, workspace attachment, then ledger. An already-existing deterministic ID is never replaced. If no successful ledger entry exists, a retry reconciles the partial outcome: it verifies the stored header, attaches the existing session if it has no workspace membership, then completes the ledger and reports `recovered`. A duplicate with a ledger entry is only reported as already imported and is not reattached.

For an existing source cwd, the importer calls `workspaceRegistry.create(cwd)` and attaches the session. A missing or non-directory cwd is a per-session failure. One failed session does not prevent later selections from importing. Persistence has no deletion API, so recovery completes the grouping and ledger rather than claiming rollback.

### Queue and ledger

`settings.json` gains only non-content records:

- `sessionImportQueue`: selected `{ source, id }` entries awaiting a first-run import.
- `sessionImports`: successful `{ source, id, sessionId }` ledger entries used to disable imported rows.
- `sessionImportStatus`: counts and per-selection errors from the latest attempt.

The Host owns one import slot. Queue entries are removed only after their attempt; a Host crash leaves remaining entries for the next start, while deterministic IDs protect entries already written. Failures are reported and do not cause an infinite startup retry loop.

### UI

First-run setup keeps its current key and MCP flow. A new Bring your existing work section lists detected sources and selectable recent sessions. Start saves the queue and exits setup normally; the Host imports in the background.

After setup, an upload/import action beside New session and DSH menu > Import sessions… open the same browser dialog. It lists the 50 newest sessions per source, marks imported rows, accepts selected source IDs, refreshes DSH's session store after every attempt, and displays imported, duplicate, and failed counts. The desktop menu dispatches a named window event; the client plugin does not query or depend on another plugin's DOM.

### Skills

Add a dedicated `opencode` skill provider for every preset and non-preset composition. It scans `$XDG_CONFIG_HOME/opencode/skills` (default `~/.config/opencode/skills`) and `.opencode/skills` at each ancestor of the session cwd, with flat root Markdown and nested `SKILL.md` discovery bounded at six levels. Hidden directories, `node_modules`, and descendants of a directory containing `SKILL.md` are skipped.

Skill IDs come from the path, not a display-oriented frontmatter `name`. DSH still requires a nonempty description and a valid DSH skill ID; entries that cannot satisfy those registry rules are skipped with a warning rather than rewritten. `metadata.opencode/autoinvoke` overrides `disable-model-invocation`. Global OpenCode roots use rank 250 and project roots ranks 150 upward from the cwd, preserving OpenCode's local-over-global precedence relative to the existing Claude/shared roots. The provider watches discovered local directories and invalidates the DSH catalog on changes. No skill files are copied. Remote catalogs, Console sharing, descriptionless skills, and OpenCode permission rules are explicitly reported compatibility gaps rather than approximated incorrectly.

## Failure behavior

- Missing source installation: hide that source.
- Source CLI unavailable, times out, or returns an unsupported shape: show a source-level diagnostic and keep the other source usable.
- Malformed transcript or unsupported session: report it by source ID and continue.
- Empty conversation: do not create a session.
- Missing project directory: report that session as not imported.
- Existing deterministic DSH ID with a ledger entry: report already imported and do not write or reattach. Without a ledger entry, verify and reconcile workspace membership and the ledger as `recovered`.
- Cancellation or Host shutdown: stop new work, close any active handle, and leave already written sessions intact.
- UI refresh failure after a successful write: preserve the import result and log the refresh problem.

## Verification

- Synthetic Claude JSONL and OpenCode export fixtures cover text, reasoning, tool transcript normalization, empty input, malformed rows, and no-reply turns.
- Real `Session.create` validation runs against generated seeds; a fake persistence layer checks headers, deterministic IDs, no source model route, flush/close, and duplicate refusal.
- Discovery tests use temporary homes and a fake OpenCode executable; no personal transcripts are read.
- Setup tests prove selection revalidation and queue persistence.
- Host route tests prove owner-route registration, selection validation, per-session failures, and result reporting.
- Browser bundle checks and desktop end-to-end coverage prove the sidebar action, menu event, import, and session refresh.
- Skill provider fixtures prove flat and nested discovery, depth/hidden-entry limits, path-derived IDs, invocation overrides, local-over-global precedence, change invalidation, and registration in every preset and non-preset composition.
- Focused tests run first, followed by the complete `npm test` suite.
