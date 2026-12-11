# Release Automation Design

## Intent

Remove manual version-file editing, local release builds, checksum creation, and asset uploads while preserving pull-request review and an optional approval gate before publication.

## Goals

- A maintainer can dispatch **Prepare release** with an optional version. The default increments the current beta number, or the patch for a stable version.
- Automation synchronizes `shell/package.json`, `shell/package-lock.json`, `bundle/package.json`, and `plugins/package.json`, runs the full test suite, and opens a `release/v<version>` PR with a CI status.
- Merging that PR, or pushing a matching version tag manually, runs a clean build and the existing Ubuntu package tests.
- CI publishes the exact tested `.deb`, `SHA256SUMS`, and generated notes as a GitHub prerelease for beta versions or a normal release for stable versions.
- Reruns do not create duplicate tags or releases; existing assets are replaced only after the new checks pass.

## Non-goals

- Releasing every merge to `main` automatically.
- Auto-merging release PRs or bypassing review.
- Changing the pinned upstream dsh version or release packaging behavior.
- Publishing a live release as a test of this implementation.

## Approaches

**Chosen: workflow-created release PR plus tag-driven build.** A dispatch creates the version PR. Its merge supplies the release commit. CI builds and verifies it, then a publish job with the `release` environment creates the tag and GitHub release. This removes both manual version editing and uploads while keeping human review.

Tag-only automation was rejected for this goal because version files still need manual edits. Releasing every merge was rejected because beta timing and notes need human control.

## Parts

- `scripts/release-version.mjs`: validates and computes versions, synchronizes the four manifests, checks them, and renders release/PR notes from Git history.
- `.github/workflows/release.yml`: `prepare`, `build`, and `publish` jobs. Prepare runs on dispatch. Build runs on a merged `release/v*` PR or a manual `v*` tag. Publish downloads the tested artifacts and creates or updates the release.
- `pipeline/test/release-version.test.mjs` and `pipeline/test/release-workflow.test.mjs`: behavior and workflow invariant coverage.

## Constraints

- Never push to `main`; release preparation always uses a PR.
- Build once from the release commit and publish those same artifacts.
- Pin third-party actions by full commit SHA. Build jobs have read-only contents; only prepare/publish jobs receive the write scopes they need.
- Use `GITHUB_TOKEN`, not a personal token. Validate branch, title, and version before acting on a merged release PR.
- Keep the `release` environment on the publish job so repository settings can require approval without changing the workflow.
- Preserve existing package naming and the four-version-file convention.
- Reject duplicate versions during preparation. Before editing an existing release, require its tag to identify the exact tested commit.

## Verification and recovery

Unit-test version calculation, manifest updates, mismatch rejection, and note rendering. Parse the workflow to verify triggers, permissions, action pins, environment isolation, and artifact flow. Run the complete repo suite and a clean local build without publishing. The first live run remains a maintainer action. A failed run creates no release; a rerun after a partial publish updates notes and replaces assets only after verification.
