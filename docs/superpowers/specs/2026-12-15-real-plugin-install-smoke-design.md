# Real curated-plugin install smoke

## Intent

Prove that the published curated index leads to a working installation, not only an accurate Discover listing and cancellation dialog. The existing E2E test uses a loopback index and deliberately installs nothing.

## Goals

- In a clean profile, install Notion from its official npm package and Agent Router from its reviewed full Git commit through Discover.
- Verify the exact dependencies and package files appear, both plugins become available without credentials, and no unexpected package is substituted.
- Restart and verify both remain installed exactly once, then uninstall and verify removal persists.
- Run the live smoke during release package verification on Ubuntu 24.04 and 26.04.

## Non-goals

- Configure Notion credentials or call external services.
- Exercise every curated plugin or dependency build-script approval.
- Replace the existing hermetic Discover test or make routine local `npm test` depend on npm/GitHub availability.

## Constraints

- Test data and plugins go only in the throwaway profile; the developer profile is untouched.
- The production index is read-only. No plugin is installed into the source checkout.
- Live-network failures must remain visible as smoke failures, not be retried into a false pass.

## Approaches

1. Extend the loopback fixture with installable fake packages. This is deterministic but would not prove the production index, npm package, Git commit, or upstream installer works.
2. Add a live production-index smoke, enabled only for release package verification. This proves the real user path while keeping the existing loopback test for routine deterministic coverage.

Choose approach 2.

## Implementation

- Add a separate E2E smoke gated by `DSH_LINUX_REAL_PLUGIN_INSTALL=1`.
- Reuse the existing real Electron/CDP helpers. Launch with the production index and a clean profile, confirm each install, wait for the installed state, and inspect the profile and package directory.
- Assert Agent Router resolves to `gengwg/dsh-agent-router` at the reviewed commit and Notion resolves to the official scoped package.
- Restart through the app, confirm one installed entry per plugin, then uninstall both and confirm profile/package removal after another restart.
- Enable the gate in the Ubuntu package harness, not in the default local test command. Preserve the existing cancelled-install and opt-out test unchanged.

## Verification

- Run the live smoke locally against the production index on a clean profile.
- Run the full default `npm test` and both Ubuntu package suites with the live gate enabled.
- Review the final diff and package logs before opening a PR.
