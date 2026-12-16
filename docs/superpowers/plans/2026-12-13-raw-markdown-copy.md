# Raw Markdown Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a temporary local Copy action to rendered Markdown previews that preserves exact source text until upstream ships equivalent behavior.

**Architecture:** Extend the existing `dsh-linux-plugins` browser artifact with one keyed `sidebar.right.tab.document.action` registration for `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown`. A pure document-copy helper guards content eligibility; a Session-aware reader gets complete original bytes through `workspaceFiles.readBytes` and UTF-8 decodes them before the shared clipboard write. The React action owns button state and feedback. No installed upstream files are modified.

**Tech Stack:** JavaScript, React through DSH's module loader, Cordis slots, Node.js built-in test runner, existing DSH UI primitives.

**Spec:** `docs/superpowers/specs/2026-12-13-raw-markdown-copy-design.md`

## Global Constraints

- Do not patch installed `node_modules` or reconstruct Markdown from rendered DOM.
- Copy only complete text content (`kind === 'text' && eof === true`); never silently copy partial content.
- Use no new dependencies and make no commits unless the user explicitly asks.
- Keep Plain text and other renderers unchanged by registering only the Markdown renderer key.
- Keep the local action across routine upgrades; remove it only after verifying an official release includes equivalent functionality.

## Review Focus

- Partial Markdown reads must not reach the clipboard; Task 1 tests `eof: false` with a writer that must remain uncalled.
- Bytes and renderer-owned content must not produce a text copy; Task 1 tests both non-text variants.
- Clipboard rejection must produce `copyFailed`, not `copied`; Task 1 tests a false-returning writer.
- Markdown markers, CRLF newlines, and trailing newlines must survive byte-for-byte; Task 1 asserts the exact writer argument.
- The keyed registration must not replace another renderer's action; Task 1 asserts the exact Markdown key, and Task 2 checks Plain text and Code in the GUI.

---

### Task 1: Markdown document-copy action

**Files:**
- Modify: `plugins/src/client.js`
- Modify: `plugins/package.json`
- Modify: `plugins/test/agent-session-import-client.test.js`
- Create: `plugins/test/document-copy-client.test.js`

**Interfaces:**
- Consumes: slot owner `{ content: DocumentContent }`; DSH `writeClipboard(text: string): Promise<boolean>`; Markdown key `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown`.
- Produces: internal `copyDocumentText(content, read, write): Promise<'copied' | 'copyFailed' | 'unavailable'>`, a Session-aware source reader, and `CopyMarkdownAction({ content, t, useTabInfo, readSource })`; expose the helpers for the existing VM-based tests.

- [ ] **Step 1: Write failing registration and helper tests**

Update the existing import-client registration test to select its own registration/locale rather than asserting global counts. In `document-copy-client.test.js`, load `plugins/src/client.js` with the same VM pattern and assert:

- applying the module registers `sidebar.right.tab.document.action` with key `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown` and a function component;
- complete text such as `# Summary\r\n\r\n- **bold** and \`code\`\r\n` reaches the writer unchanged and returns `copied` when the writer returns true;
- a false writer returns `copyFailed`;
- a source-read failure returns `copyFailed` without writing;
- the source reader decodes complete original bytes from the addressed Session file;
- `eof: false`, `{ kind: 'bytes', data }`, and `{ kind: 'renderer' }` return `unavailable` without invoking the writer.

- [ ] **Step 2: Run the focused tests and verify failure**

Run: `node --test test/agent-session-import-client.test.js test/document-copy-client.test.js` from `plugins/`.

Expected: FAIL because the Markdown registration and `_copyDocumentText` do not exist.

- [ ] **Step 3: Implement the action and manifest dependency**

In `plugins/src/client.js`, add the `copyDocumentText` guard/writer helper and a `CopyMarkdownAction` that:

- renders nothing for non-text content;
- disables Copy with an explanatory tooltip for incomplete text;
- uses `IconCopyOutlineRegular`, `IconCheckOutlineRegular`, `Tooltip`, and `writeClipboard`;
- reports Copy, Copied, and Copy failed states through the existing locale pattern;
- uses a 28px transparent toolbar button consistent with the preview's existing controls.

Register the action and its locale alongside the existing import action, disposing both registrations together. Add `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`, `@deepseek-ai/dsh-api-remotes`, and `@deepseek-ai/dsh-api-workspace-files` to the `dsh.client.inject` list in `plugins/package.json`, and add `remote` and `remote.workspaceFiles` to `module.inject`. Keep runtime imports to the existing baseline modules.

- [ ] **Step 4: Run focused tests and verify success**

Run: `node --test test/agent-session-import-client.test.js test/document-copy-client.test.js` from `plugins/`.

Expected: PASS for registration, exact-source copying, failure, incomplete, and non-text cases.

- [ ] **Step 5: Run the plugin suite**

Run: `npm test` from `plugins/`.

Expected: all plugin tests pass without modifying unrelated tests to accept regressions.

### Task 2: Installation, migration note, and end-to-end verification

**Files:**
- Modify: `README.md`
- Modify: `plugins/src/client.js` only if GUI verification exposes a defect
- Modify: `plugins/test/document-copy-client.test.js` to reproduce any defect before fixing it

**Interfaces:**
- Consumes: Task 1's keyed Markdown action and local development-install script.
- Produces: an installed temporary action and an explicit upgrade/removal note linked to upstream Discussion #15550.

- [ ] **Step 1: Record the conditional removal policy**

Add a short Upgrades note in `README.md`: the local rendered-Markdown copy action remains across version bumps and is removed only after verifying that the installed official release includes equivalent behavior from Discussion #15550.

- [ ] **Step 2: Refresh the local runtime and run broader verification**

Run: `scripts/dev-install.sh` from the repository root, then `npm run test:unit`, then `npm test`.

Expected: installation completes and all unit and end-to-end tests pass. Inspect the full results and report any pre-existing environment limitation rather than claiming success.

- [ ] **Step 3: Build and install the local package for GUI verification**

With the user's approval for replacing the installed desktop package, run `npm run build` and install the newly built `.deb` using the repository's established package-install path. Restart the existing DSH Linux app rather than starting a replacement web server.

Expected: the existing GUI URL serves the updated local plugin after refresh/restart.

- [ ] **Step 4: Verify actual clipboard behavior and renderer isolation**

Open a small `.md` file in rendered Markdown view and activate Copy. Paste into a plain-text editor and confirm headings, bullets, bold markers, inline-code backticks, links, and newlines are preserved. Switch to Plain text and Code and confirm the temporary action disappears in both, with Code's original Copy control retained. For a partially loaded file, confirm the temporary action is disabled and writes nothing.

Expected: rendered Markdown remains active, exact source reaches the clipboard, no duplicate Copy action appears in Plain text or Code, Code keeps its native Copy control, and incomplete content cannot be copied.

- [ ] **Step 5: Review the final diff**

Inspect only the intended plugin, manifest, tests, README, spec, and plan changes. Confirm no installed upstream source, user-owned untracked file, dependency pin, or unrelated test was changed.

Expected: the diff contains only the approved temporary feature and its verification/documentation changes.
