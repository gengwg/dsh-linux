# Release Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automate release-version PRs, clean package verification, checksum generation, tagging, and GitHub release publication.

**Architecture:** A small Node CLI owns version and note behavior. One GitHub Actions workflow separates preparation, artifact construction, and environment-gated publication. Unit and workflow-invariant tests exercise behavior without publishing.

**Tech Stack:** Node.js ESM, node:test, GitHub Actions, `gh` CLI, existing npm build/test scripts.

**Spec:** `docs/superpowers/specs/2026-12-08-release-automation-design.md`

## Global Constraints

- No direct pushes to `main`, no live release during implementation, and no new runtime dependencies.
- The four version files stay synchronized; the tag must match them.
- Publish only the artifacts that passed `npm test`, `npm run build`, and `npm run test:ubuntu` in CI.
- Pin actions by full SHA and scope credentials per job.

## Review Focus

- Invalid versions and mismatched manifests must fail before a branch or tag is created (Task 1).
- A non-release PR must never publish (Task 2).
- A beta release must be marked prerelease; stable must not (Task 2).
- Publish must use downloaded, checksum-verified build artifacts rather than rebuilding (Task 2).
- Reruns must update rather than duplicate a release (Task 2).

---

### Task 1: Version and release-note CLI

**Files:**
- Create: `scripts/release-version.mjs`
- Test: `pipeline/test/release-version.test.mjs`

**Interfaces:**
- Produces: `nextVersion(version)`, `setVersion(root, version)`, `assertVersion(root, version)`, `renderNotes({ version, previousTag, subjects })`; CLI commands `next`, `set`, `check`, and `notes`.

- [ ] **Step 1: Write failing tests** for beta/patch increments, invalid versions, all four manifest updates, mismatch rejection, and subject-list note rendering.
- [ ] **Step 2: Run** `node --test pipeline/test/release-version.test.mjs` and confirm the script is missing.
- [ ] **Step 3: Implement the CLI** using only `node:fs`, `node:path`, and `node:child_process`. Preserve each JSON file's indentation and final newline.
- [ ] **Step 4: Run** `node --test pipeline/test/release-version.test.mjs` and confirm all cases pass.
- [ ] **Step 5: Commit** `Add release version automation`.

### Task 2: Prepare, build, and publish workflow

**Files:**
- Create: `.github/workflows/release.yml`
- Test: `pipeline/test/release-workflow.test.mjs`

**Interfaces:**
- Consumes: Task 1 CLI commands.
- Produces: dispatch-created `release/v<version>` PRs; verified `dist/*.deb`, `dist/SHA256SUMS`, and `dist/RELEASE.md`; idempotent GitHub releases.

- [ ] **Step 1: Write failing workflow-invariant tests** for dispatch and merged-release-PR conditions, manual-tag support, version checks, full test/package commands, action SHA pins, credential scopes, artifact download, checksum verification, environment gating, and prerelease selection.
- [ ] **Step 2: Run** `node --test pipeline/test/release-workflow.test.mjs` and confirm the workflow is missing.
- [ ] **Step 3: Implement `prepare`, `build`, and `publish` jobs** using the existing setup/build scripts and `gh` for PR/status/release operations. Pass untrusted refs through environment variables and shell case checks, never inline script interpolation.
- [ ] **Step 4: Run** `node --test pipeline/test/release-workflow.test.mjs` and `node -e "JSON.parse(require('node:fs').readFileSync('runtime/package.json','utf8'))"` and confirm workflow YAML parses and all invariants pass.
- [ ] **Step 5: Commit** `Automate release verification and publication`.

### Task 3: End-to-end local verification and documentation

**Files:**
- Modify: `README.md` release section.
- Verify: all Task 1–2 files.

**Interfaces:**
- Produces: maintainer instructions for dispatching and approving releases.

- [ ] **Step 1: Document** dispatch inputs, merge behavior, the `release` environment, manual-tag compatibility, and rerun behavior.
- [ ] **Step 2: Run** `node --test pipeline/test/release-version.test.mjs pipeline/test/release-workflow.test.mjs` and inspect the output.
- [ ] **Step 3: Run** `PATH="$PWD/vendor/x64/node/bin:$PATH" npm test` and `PATH="$PWD/vendor/x64/node/bin:$PATH" npm run build`; require zero failures and a clean package version.
- [ ] **Step 4: Review** the complete diff for secret exposure, untrusted interpolation, unintended version changes, and duplicate-release paths. Do not dispatch a live release.
- [ ] **Step 5: Commit** `Document automated releases`.
