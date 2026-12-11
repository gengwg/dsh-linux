# Claude Code and OpenCode Session Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import selected local Claude Code and OpenCode conversations as native, continuable DSH sessions from first-run setup or a persistent sidebar/menu action, with live OpenCode skill discovery.

**Architecture:** Source adapters normalize conversations into a small format-independent shape. A shared builder creates valid DSH seed events and a cold writer persists deterministic IDs through DSH's session API. One optional Host plugin owns queue processing, deduplication, workspace recovery, and owner-only routes; first-run setup queues IDs while the browser and desktop menu call the same importer directly.

**Tech Stack:** Node 22 ESM, Electron, React through DSH's browser module table, DSH 0.2.2-rc.5 session/workspace/client APIs, Node test runner, existing `yaml` runtime package.

**Spec:** [2026-12-07-agent-session-import-design.md](../specs/2026-12-07-agent-session-import-design.md)

## Global Constraints

- Add no dependencies and make no commits, pushes, pull requests, profile changes, or writes to source-tool data.
- Preserve plain JavaScript ESM and existing repository conventions.
- Resume with the current DSH preset and model; never restore source provider/model routes.
- Use `Session.create` and `sessionPersistence.create`; never hand-write DSH JSONL.
- Source `(source, id)` maps to one deterministic DSH ID and is never updated or overwritten.
- Source content stays local until a user explicitly resumes an imported session.
- Run focused tests before broader suites; do not patch failing tests to match implementation.

## Review Focus

- A Host crash after session flush but before attachment/ledger: the next attempt must reconcile without rewriting history. Covered by Task 1's recovery test and Task 4's queue test.
- A transcript changes, exceeds bounds, or has an unterminated/malformed row: fail that session explicitly rather than importing a silent prefix. Covered by Tasks 2 and 3.
- A renderer supplies stale, malformed, or excessive selections: revalidate against fresh discovery and cap the body/selection count. Covered by Task 4 route tests and Task 6 setup tests.
- A source session has no usable project directory or its workspace attachment fails: report the partial outcome and keep later imports running. Covered by Task 1 and Task 4 tests.
- OpenCode skills have nested grouping, duplicate IDs, display-name frontmatter, or invocation overrides: preserve path IDs and documented precedence or skip with a warning. Covered by Task 7.

---

### Task 1: Native Event Builder and Cold Writer

**Files:**
- Create: `plugins/src/agent-session-import/events.js`
- Create: `plugins/src/agent-session-import/importer.js`
- Test: `plugins/test/agent-session-import-core.test.js`

**Interfaces:**
- `importedSessionId(source, id): SessionId` returns a version-5-style UUID from `dsh-linux-session-import\0<source>\0<id>`.
- `buildSessionEvents(conversation, { createId?, maxTitleBytes? }): SessionEvent[]` validates normalized turns and adds the empty system head, native messages, optional pinned title, and balanced turns.
- `toolTranscript({ source, name, input, output, error, status }): { type: 'text', text }` creates a bounded read-only assistant block.
- `importConversations(deps, selections, { signal?, onProgress? }): Promise<ImportResult>` loads, validates, writes, attaches, and reconciles selected conversations.

Normalized conversation shape:

```text
{ source, id, title?, cwd, updatedAt,
  turns: [{ time, user: string, assistant: [{ type: 'text'|'reasoning', text: string }] }],
  warnings: string[] }
```

`deps` contains `{ env, persistence, sessionData, agents, workspaceRegistry?, loadConversation, ledger }`. `ledger.has(source, id, sessionId)` checks a completed entry and `ledger.record({ source, id, sessionId })` completes it after attachment. Results contain `imported`, `recovered`, `duplicates`, `failed`, and `warnings` arrays.

- [ ] **Step 1: Write failing builder and identity tests**

Cover contiguous seqs/nondecreasing times, empty system head, user/assistant/reasoning blocks, title normalization, no-reply error ending, empty-conversation refusal, 32 KiB tool truncation marker, and identical IDs for repeated source keys. Assert no source preset/model route is stored and assistant provenance is `dsh-linux-import`.

- [ ] **Step 2: Run the core tests and verify failure**

Run: `node --test plugins/test/agent-session-import-core.test.js`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the event builder**

Use `Session`, `SessionId`, `MessageId`, `SessionSeq`, `SESSION_FORMAT_VERSION` from DSH and `normalizeSessionTitle` from `dsh-session-title`. Do not persist `session/end-seed` or source model metadata.

- [ ] **Step 4: Write failing cold-write and recovery tests**

Use real `Session.create` validation plus a fake persistence handle. Prove create → append → flush → close, projection refresh, original cwd, workspace create/attach, per-session failure continuation, duplicate refusal, and recovery of an existing session without attachment or ledger. Prove an already-ledgered duplicate is not reattached.

- [ ] **Step 5: Implement `importConversations`**

Check `persistence.stat` before writing and catch the already-exists race. Write order is flush/close, attachment, ledger callback. Reconcile only when no ledger entry exists. Never delete or rewrite an existing session.

- [ ] **Step 6: Run the focused tests**

Run: `node --test plugins/test/agent-session-import-core.test.js`
Expected: PASS.

### Task 2: Claude Code JSONL Adapter

**Files:**
- Create: `plugins/src/agent-session-import/claude-code.js`
- Create: `plugins/src/agent-session-import/sources.js`
- Test: `plugins/test/agent-session-import-claude.test.js`

**Interfaces:**
- `listClaudeSessions({ home, limit? }): Promise<SessionSummary[]>`
- `readClaudeSession({ home, id }): Promise<Conversation>`
- `discoverSessions({ env, limit?, exec? }): Promise<{ sessions, errors }>`
- `resolveSelections({ env, selections, exec? }): Promise<SessionSummary[]>` revalidates IDs against fresh discovery.
- `loadConversation({ env, selection, exec? }): Promise<Conversation>` dispatches by source.

- [ ] **Step 1: Add synthetic failing fixtures and tests**

Fixtures cover user text, assistant text/thinking, adjacent rows sharing a message ID, tool use/results/errors, compact summary followed by a real prompt, sidechains, title metadata, malformed JSON, unterminated tail, conflicting duplicate UUID, unknown visible blocks, missing cwd, and a changing file.

- [ ] **Step 2: Run the adapter tests and verify failure**

Run: `node --test plugins/test/agent-session-import-claude.test.js`
Expected: FAIL because the adapter is absent.

- [ ] **Step 3: Implement bounded streaming discovery and parsing**

Read `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/<project>/<uuid>.jsonl`, accept only regular UUID-named files without following symlinks, sort by mtime, and use row-level cwd/title/summary rather than decoding directory names. Bound files at 64 MiB and 50,000 records. Reject malformed rows, conflicting duplicates, file mutation during reading, and unknown visible content. Exclude sidechains/team rows and do not read subagent files.

- [ ] **Step 4: Normalize main-thread history**

Join genuine user/assistant history, prefix compact summaries to the next real prompt with an explicit imported-context label, omit trailing summaries with a warning, and turn tool activity into bounded `toolTranscript` blocks. Do not infer success for pending tools and do not fabricate compaction lifecycle events.

- [ ] **Step 5: Implement shared discovery/selection dispatch**

Aggregate sources independently, preserve source-level diagnostics, cap each source at 50 summaries, and reject malformed, duplicate, stale, or excessive selections.

- [ ] **Step 6: Run the focused tests**

Run: `node --test plugins/test/agent-session-import-claude.test.js`
Expected: PASS.

### Task 3: OpenCode V1/V2 Adapter

**Files:**
- Create: `plugins/src/agent-session-import/opencode.js`
- Test: `plugins/test/agent-session-import-opencode.test.js`
- Modify: `plugins/test/agent-session-import-claude.test.js` only if shared dispatch needs additional assertions

**Interfaces:**
- `listOpenCodeSessions({ env, limit?, exec? }): Promise<SessionSummary[]>`
- `readOpenCodeSession({ env, id, exec? }): Promise<Conversation>`
- `parseOpenCodeExport(document, fallback?): Conversation`

`exec(args, options)` returns `{ stdout, stderr }` and never invokes a shell.

- [ ] **Step 1: Write failing V1/V2 fixtures and CLI-double tests**

Cover V1 `{info, parts}` and V2 direct message unions; text, reasoning, completed/error/pending tools; synthetic/system/skill/control records; missing title/cwd; empty and ambiguous exports; list rows wrapped in `{data}` or returned as an array; V1/V2 export command capability detection; and operational export errors that must not trigger a V1 retry.

- [ ] **Step 2: Run the adapter tests and verify failure**

Run: `node --test plugins/test/agent-session-import-opencode.test.js`
Expected: FAIL because the adapter is absent.

- [ ] **Step 3: Implement current discovery**

Run `opencode --standalone api get /api/session --param limit=<n> --param parentID=null` with a timeout and 10 MiB output bound. Accept documented cursor-wrapped or array responses, map `location.directory`/`directory` and `time` shapes, and add a V1 JSON-index fallback only when the API operation is unavailable.

- [ ] **Step 4: Implement export capability detection and parsing**

Use `opencode session export <id>` when supported and `opencode export <id>` only for an unknown-subcommand result. Parse stdout only, cap exports at 64 MiB, and distinguish V1 from V2 structurally. Preserve original cwd/title/time and never copy source model fields into the normalized conversation.

- [ ] **Step 5: Normalize messages conservatively**

Import direct user messages and settled assistant text/reasoning. Convert completed/error tool state to read-only bounded transcript text, warn on unfinished tools, skip non-model control records, and reject unknown visible shapes rather than dropping them silently.

- [ ] **Step 6: Run both adapter suites**

Run: `node --test plugins/test/agent-session-import-claude.test.js plugins/test/agent-session-import-opencode.test.js`
Expected: PASS.

### Task 4: Host Plugin, Queue, and Owner-Only Routes

**Files:**
- Create: `plugins/src/agent-session-import/store.js`
- Create: `plugins/src/agent-session-import/protocol.js`
- Create: `plugins/src/agent-session-import/index.js`
- Modify: `plugins/package.json`
- Modify: `bundle/cordis.patch.yml`
- Test: `plugins/test/agent-session-import-host.test.js`

**Interfaces:**
- Store keys: `sessionImportQueue`, `sessionImports`, `sessionImportStatus`.
- Routes: `GET /api/dsh-linux-session-import/limits`, `GET /api/dsh-linux-session-import`, and bounded JSON `POST /api/dsh-linux-session-import`.
- `GET` returns fresh summaries/diagnostics, ledger hints, active state, and last status. `POST` accepts at most 100 `{source,id}` entries and returns `ImportResult`.

- [ ] **Step 1: Write failing store and route tests**

Cover settings preservation, queue deduplication, failed-attempt removal without infinite startup retries, crash recovery, busy responses, malformed/stale selections, bodies over 64 KiB, one import slot, and owner-only exact-route registration.

- [ ] **Step 2: Run the Host tests and verify failure**

Run: `node --test plugins/test/agent-session-import-host.test.js`
Expected: FAIL because the Host modules are absent.

- [ ] **Step 3: Implement the store and wire validation**

Use existing `readSettings`/`writeSettings`, storing IDs, counts, and diagnostics that never include transcript content. Validate route input independently of renderer validation.

- [ ] **Step 4: Implement the optional Host plugin**

Require session persistence; make connection, workspace registry, and projection cache optional for headless compositions. Process first-run queue in the background, abort and await active work on disposal, register owner-only routes when connection exists, and report per-session errors without raw transcript content.

- [ ] **Step 5: Register the bundle row and package export**

Add `dsh-linux-plugins/agent-session-import` and insert `dsh-linux-agent-session-import` in the Linux bundle. Do not enable source model or credential imports.

- [ ] **Step 6: Run the Host and adapter tests**

Run: `node --test plugins/test/agent-session-import-*.test.js`
Expected: PASS.

### Task 5: Browser Sidebar Dialog and Desktop Menu

**Files:**
- Create: `plugins/src/client.js`
- Modify: `plugins/package.json`
- Modify: `shell/src/main.js`
- Test: `plugins/test/agent-session-import-client.test.js`
- Test: `shell/test/session-import-menu.test.js`

**Interfaces:**
- Browser module ID: `dsh-linux-plugins`.
- Slot: `sidebar.session.action`; locale namespace: `dshLinuxImport`.
- Desktop event: `window.dispatchEvent(new Event('dsh-linux:import-sessions'))`.

- [ ] **Step 1: Write failing client artifact and menu tests**

Assert the module parses, registers the slot/locale, uses owner capability probing, refreshes sessions in `finally`, listens for the named event with cleanup, and has accessible labels. Assert the DSH menu item dispatches only that event and does not inspect another plugin's DOM.

- [ ] **Step 2: Run the client/menu tests and verify failure**

Run: `node --test plugins/test/agent-session-import-client.test.js shell/test/session-import-menu.test.js`
Expected: FAIL because the client and menu item are absent.

- [ ] **Step 3: Implement the browser client**

Use `window.__ModuleLoader__.load`, `require('react')`, DSH primitives, and theme tokens. Show source/title/project/time rows, imported-disabled state, recent unimported selection, progress, and imported/recovered/duplicate/failed results. Poll pending background work, refresh after completion, and abort on dialog close.

- [ ] **Step 4: Add package client metadata and desktop action**

Export `./client`, inject the existing sidebar/locale/session/renderer/workspace packages, and add DSH menu > Import sessions… using the named event. Keep the action unavailable before the main window exists.

- [ ] **Step 5: Run focused tests and inspect the final client code**

Run: `node --test plugins/test/agent-session-import-client.test.js shell/test/session-import-menu.test.js`
Expected: PASS, with no second React root or direct DOM application mount.

### Task 6: First-Run Session Selection

**Files:**
- Modify: `shell/src/setup.js`
- Modify: `shell/ui/setup.html`
- Modify: `shell/ui/setup.js`
- Modify: `shell/ui/setup.css` if the existing layout needs a session-list rule
- Test: `shell/test/setup-session-import.test.js`

**Interfaces:**
- `setupState()` adds `{ sessionSources, sessionErrors }` with metadata only.
- `applySetup(choice)` accepts optional `sessionImports`; it stores a revalidated `sessionImportQueue` without changing model/provider behavior.

- [ ] **Step 1: Write failing setup tests**

Use temporary Claude fixtures and a fake OpenCode executable. Prove recent-ten default metadata, source errors staying nonfatal, selection revalidation, queue deduplication, no queue clearing when the field is absent, and no transcript content returned to the renderer.

- [ ] **Step 2: Run the setup tests and verify failure**

Run: `node --test shell/test/setup-session-import.test.js`
Expected: FAIL because setup does not expose session selection.

- [ ] **Step 3: Implement main-process discovery and queueing**

Reuse `discoverSessions`/`resolveSelections` from the plugin module. Do not write DSH sessions in Electron and do not run imports before the Host exists.

- [ ] **Step 4: Implement the first-run UI**

Add Bring your existing work with per-source recent session checkboxes, selected counts, source diagnostics, and a clear statement that sources are unchanged and import is available later. Hide the section when no sources are found and leave existing key/MCP behavior intact.

- [ ] **Step 5: Run setup and existing shell tests**

Run: `node --test shell/test/*.test.js`
Expected: PASS.

### Task 7: OpenCode Local Skill Provider

**Files:**
- Create: `plugins/src/opencode-skills.js`
- Modify: `plugins/package.json`
- Modify: `bundle/cordis.patch.yml`
- Test: `plugins/test/opencode-skills.test.js`

**Interfaces:**
- `discoverSkills(roots): Promise<SkillCandidate[]>`
- `OpenCodeSkillProvider` implements `list`, `get`, and `dispose` through DSH's existing provider contract.
- Global rank 250; project ranks begin at 150 nearest cwd and increase toward ancestors.

- [ ] **Step 1: Write failing skill-tree and precedence tests**

Cover flat Markdown, direct and grouped `SKILL.md`, depth six, hidden/`node_modules` entries, stop-at-skill behavior, display-name versus path ID, missing/invalid descriptions, `metadata.opencode/autoinvoke` overriding `disable-model-invocation`, duplicate IDs, ancestor precedence, body reload, and watcher invalidation/disposal.

- [ ] **Step 2: Run the skill tests and verify failure**

Run: `node --test plugins/test/opencode-skills.test.js`
Expected: FAIL because the provider is absent.

- [ ] **Step 3: Implement scanning and parsing**

Use existing `yaml`, Node filesystem APIs, and DSH candidate shapes. Skip entries DSH cannot represent, with bounded warnings. Watch discovered local directories with Node `fs.watch`, debounce invalidation, and close all handles on disposal.

- [ ] **Step 4: Register one provider for all compositions**

Add the package export and one bundle row after the existing skill providers. Do not duplicate it in generated presets; verify interactive sessions consume the top-level provider.

- [ ] **Step 5: Run skill and bundle tests**

Run: `node --test plugins/test/opencode-skills.test.js bundle/test/*.test.js`
Expected: PASS.

### Task 8: End-to-End Verification and Documentation

**Files:**
- Modify: `test/e2e/headless.test.mjs`
- Modify: `test/e2e/app.test.mjs` if desktop automation already exposes the required controls
- Modify: `README.md`
- Refresh: `runtime/node_modules/dsh-linux-*` with verified `cp -a` source copies (avoid `scripts/dev-install.sh` and its unconfirmed `rm -rf`)

- [ ] **Step 1: Add real-runtime import coverage**

Use only synthetic homes and source fixtures. Import through the real composed Host, cold-read the resulting session, resume it with the mock DSH model, and assert imported history reaches the request while the request uses `mock-model`, not a source route. Repeat the import and assert no duplicate. Add an OpenCode skill canary to the existing context test.

- [ ] **Step 2: Add desktop flow coverage**

Exercise first-run selection or the persistent import action through existing CDP helpers. Prove the dialog opens, imports a selected fixture, refreshes the list, and reopens from the desktop menu event.

- [ ] **Step 3: Run focused runtime tests**

Run the new headless and desktop tests individually. Expected: PASS before proceeding.

- [ ] **Step 4: Update user documentation**

Document entry points, source support, local-only processing, deduplication, current DSH preset/model behavior, and explicit fidelity limits. Keep README concise and do not claim nested source subagents, attachments, or source-model restoration.

- [ ] **Step 5: Regenerate and review the complete diff**

Copy `plugins/.` and `bundle/.` into their verified runtime package directories with `cp -a`, inspect `git diff --check` and the final diff, and ensure no dependency, lockfile, or unrelated generated changes appear.

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: PASS. Report measured totals and any environment-limited tests; do not claim unrun coverage.
