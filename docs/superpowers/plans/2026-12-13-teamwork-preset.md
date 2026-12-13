# Teamwork Preset Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an optional Teamwork preset that is Build plus Agent Teams for new root sessions, without affecting Standard or existing sessions.

**Architecture:** Clone Build in the existing preset generator. A Host-mounted plugin enables Team mode through the existing `agentTeams` service for Teamwork selections and header-created startup Agents. It defers selection-event persistence to avoid a nested Session flush and reverses only its own activations when the preset changes.

**Tech Stack:** ESM JavaScript, Cordis YAML presets, node:test, existing Electron/CDP e2e harness.

**Spec:** `docs/superpowers/specs/2026-12-13-teamwork-preset-design.md`

## Global Constraints

- Build remains the initially selected preset; Teamwork is optional.
- Do not set Host-wide `agent-team.defaultEnabled`.
- Do not enable Team mode for subagents or resumed sessions.
- No new dependencies and no commits/pushes unless explicitly requested.

## Review Focus

- A resumed root with a saved Team selection must not be overridden (Task 1).
- A subagent creation must not enable Team mode independently (Task 1).
- Teamwork must add task tools on its first model step, while Build remains off (Task 3).
- Switching a plugin-enabled session back to Build disables Team mode (Tasks 1 and 3).
- A header-created Teamwork Agent enables Team mode at startup without affecting resume (Task 1).

---

### Task 1: Preset activation plugin

**Files:**
- Create: `plugins/src/teamwork.js`
- Create: `plugins/test/teamwork.test.js`
- Modify: `plugins/package.json`

**Interfaces:**
- Produces: `name = 'dsh-linux-teamwork'`, `inject = ['agentTeams', 'agents', 'agentPresets']`, and `apply(ctx)` registering `agent-preset/selected` and `agent/created` listeners plus tracking for plugin-enabled sessions.

- [ ] Write failing tests proving deferred selection activation, header startup activation, switch-back deactivation, and no activation for Standard, resumed sessions, or subagents.
- [ ] Run `node --test plugins/test/teamwork.test.js` and confirm failure because the module is absent.
- [ ] Implement the smallest listener and export it as `dsh-linux-plugins/teamwork`.
- [ ] Run the same test and confirm PASS.

### Task 2: Generate the Teamwork preset

**Files:**
- Modify: `bundle/scripts/gen-presets.mjs`
- Modify: `bundle/generated/presets.patch.yml`
- Modify: `bundle/test/presets.test.js`

**Interfaces:**
- Consumes: `dsh-linux-plugins/teamwork` from Task 1.
- Produces: a `preset-teamwork` declaration with `config.id = 'teamwork'`, name `Teamwork`, order `2`, and the Build plugin list plus `mode-teamwork`.

- [ ] Add failing declaration tests for identity, order, the activation plugin, and unchanged Build behavior/order.
- [ ] Run `node --test bundle/test/presets.test.js` and confirm failure because Teamwork is absent.
- [ ] Generate Teamwork from Build, shift later modes by one order, and regenerate the checked-in patch.
- [ ] Run the test again and confirm PASS.

### Task 3: Real preset behavior and final verification

**Files:**
- Modify: `test/e2e/app.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: the generated Teamwork preset and activation plugin.

- [ ] Add an e2e that selects Teamwork and asserts its first request includes `team_task_create`, then selects Build and asserts the first request excludes it.
- [ ] Run the named e2e and confirm it fails before implementation; run it again after Tasks 1–2 and confirm PASS.
- [ ] Document the optional Teamwork preset in `README.md`.
- [ ] Run focused tests and `npm test`, separating the three known npm-signature baseline failures from regressions.
- [ ] Have a fresh reviewer inspect the final diff and test evidence; fix correctness findings and run `git diff --check` plus a process-leak check.
