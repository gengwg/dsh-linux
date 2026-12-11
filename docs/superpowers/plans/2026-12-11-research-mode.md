# Research Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Research mode, on by default, whose persona carries the research method.

**Architecture:** One more preset derived from upstream's standard preset by `gen-presets.mjs`, like Debug.

**Tech Stack:** Node, dsh presets (YAML), node:test e2e against the Electron app.

**Spec:** `docs/superpowers/specs/2026-12-11-research-mode-design.md`

## Global Constraints

- Mode id `research`, name `Research`, order 4; On-call order 5.
- No tool policy, no new plugin.

## Review Focus

- No DeepSeek credential: `web_search` is withheld; the persona must name the fix (DeepSeek API key under Keys and connectors) and carry on with `web_fetch`. Pinned by the e2e test asserting the persona text reaches the model.
- Build stays the default mode after adding a preset. Pinned by the existing roster test, which clicks Build as the current mode.

---

### Task 1: Research preset

**Files:**
- Modify: `bundle/scripts/gen-presets.mjs`
- Regenerate: `bundle/generated/presets.patch.yml`
- Test: `test/e2e/app.test.mjs`
- Docs: `README.md` (Modes line)

- [ ] **Step 1: Write the failing test** `app: Research mode carries the research method and says when web search is missing`: select Research in the mode menu, send a question, assert the first request offers `web_fetch` and its messages match `/primary sources/` and `/DeepSeek API key/`. Extend the roster check to include "Research".
- [ ] **Step 2: Run it, expect FAIL** (`node --test --test-name-pattern Research test/e2e/app.test.mjs`): no Research option.
- [ ] **Step 3: Add the `research` adapt() call and the `preset-research` insert row; regenerate with `node bundle/scripts/gen-presets.mjs`; `./scripts/dev-install.sh`.**
- [ ] **Step 4: Run the test, expect PASS; then `npm test`.**
- [ ] **Step 5: README line; commit.**
