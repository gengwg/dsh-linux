# Default Curated Plugin Index Design

## Intent

Make DSH Linux's Discover tab useful on first run without creating a new registry or weakening plugin installation trust. Ship a small community-curated index containing official DeepSeek packages and explicitly reviewed additional plugins.

## Goals

- Reuse upstream DSH's experimental Custom plugin indexes bundle, Discover UI, installer, compatibility checks, and build-script approvals.
- Publish one static format-1 index at a stable project-controlled HTTPS URL.
- Generate the index from the existing curated admission list and exact versions that passed the upgrade pipeline.
- Add the default source once, preserve user-added sources, and never re-add the default after the user removes it.
- Make every install explicit. No automatic package installation or build-script approval.

## Non-goals and anti-goals

- Do not build a package registry, search service, VSIX adapter, npm-search-derived store, or security-certification badge.
- Do not call the index or dsh-linux official DeepSeek products. The index is **DSH Linux Curated**, a community catalog.
- Do not fork upstream's compiled Official catalogs or modify upstream packages.
- Do not publish unreviewed or untested versions merely because a registry or generator returns them.
- Do not publish npm packages, create a Pages site, push, merge, or make the production URL live as part of local implementation.
- Do not include `dsh-message-links` initially: its reviewed manifest currently excludes DSH 0.3.

## Approaches

**Chosen: a stable, generated, static index plus one-shot profile seeding.** `packaging/curated.json` remains the admission source. The upgrade pipeline resolves exact candidates, test-installs them through DSH's preflight, and merges only compatible new versions into the checked-in generated index. A small DSH Linux plugin adds the stable source after the official market service mounts and records that the offer occurred.

Keeping only upstream's built-in Official catalogs was rejected for the chosen third-party scope: those catalogs are release-bound and cannot represent dsh-linux's own additions. A release-pinned offline index was rejected because DSH 0.3.0-rc.1 does not accept `file:` index URLs, so it would require upstream or custom-UI work. Defaulting to npm search, VS Code Marketplace, Open VSX, or an unreviewed community index was rejected because none supplies trusted DSH-specific curation and compatibility.

## Initial catalog and sources

- `@deepseek-ai/dsh-notion` and `@deepseek-ai/dsh-linear`: ordinary npm artifacts at the exact DSH candidate version selected by `match-dsh`.
- `dsh-agent-router` version `0.1.0`: the reviewed package from `https://github.com/gengwg/dsh-agent-router`, pinned to full commit `17351ce7e629f3c44b6034c9a6a24adaa9ebad82` and its manifest's DSH engine range.

The agent-router must use this Git source, not the unscoped npm name: the npm package currently named `dsh-agent-router` has a different publisher and repository. Every curated entry records its expected package name, source, publisher, license, and rationale. An entry whose source or package identity does not match is not published.

## Index generation and publication

The production source is the stable final URL:

`https://raw.githubusercontent.com/gengwg/dsh-linux/main/packaging/plugin-index.json`

The checked-in `packaging/plugin-index.json` is generated output and the version history of admitted, tested versions. A generation script:

1. Receives the same curated admission object the pipeline preflight-checked (a custom `DSH_LINUX_CURATED` list included) and the candidate DSH version.
2. Resolves npm or commit-pinned Git install specs and obtains package-owned display metadata and publish evidence. Each version's `engines.dsh` is the registry range when published, else the curated range, else, for `match-dsh`, exactly the candidate, so retained history is never offered to every DSH.
3. Retains historical versions only for packages and source identities still admitted by the curated list. Removing a package or changing its admitted source removes the corresponding entries on regeneration; installed profiles are never changed.
4. Adds only the current candidates that passed DSH's compatibility preflight. A failed, unexamined, or unexpected-package candidate is never added.
5. Validates the completed document with upstream `parseMarketIndex` and verifies every install target with `marketInstallTarget`.
6. Writes deterministic JSON. Icons are omitted initially so Discover uses its default artwork without additional image origins.

The upgrade pipeline runs generation in its scratch tree after compatibility checks and copies the generated index back only with `--apply`. `--only-compat --apply` skips the end-to-end checks, so it is accepted only for the current pin and never moves a pin; a new candidate reaches the checkout only through a full run. The ordinary test suite validates the checked-in document and its consistency with the curated list and current runtime pin. Raw GitHub on `main` is the publication mechanism: merging the eventual PR publishes the current index, and reverting that change rolls discovery back. No redirect or separate hosting service is required.

## Default source seeding and opt-out

Add `@deepseek-ai/dsh-experimental-plugin-market-bundle` through the existing `DEFAULT_BUNDLES` offer-once mechanism. Users can therefore disable Discover just as they can disable the forge bundle.

Add a small `dsh-linux-plugin-market-default` host row to the existing DSH Linux bundle. It injects `pluginMarket` and `profileContext`, so it does nothing and produces no missing-row patch warning when Discover is disabled. On activation it:

- Reads a small atomic state record under the current profile directory. A missing record means the default was never offered; a malformed or unreadable record fails closed and logs a warning.
- If the stable URL is already configured, records the offer without changing the source list.
- Otherwise calls `pluginMarket.setIndexes` with the existing sources plus the stable URL, then records the successful offer. `listIndexes` and `setIndexes` do not fetch the index.
- Never adds the source again after the record exists, including after the user removes it or upgrades dsh-linux. A failed settings write is not recorded and may be retried on a later start.

The state record is non-secret, mode-0600 data. A test/development-only `DSH_LINUX_PLUGIN_INDEX_URL` override allows a loopback index URL; the production default remains the fixed HTTPS URL above.

## Trust and failure behavior

The index is unsigned discovery metadata. Curated means admitted by this project, not security-audited or guaranteed safe. The UI and README direct users to the actual package or Git source. Discover's normal confirmation, package identity/version checks, DSH compatibility checks, and separate dependency build-script approval remain mandatory. Installed Host code continues to run outside the workspace sandbox.

An unreachable or invalid index affects Discover only. Installed plugins and upstream's built-in Official catalogs remain usable. Removing an entry from the index never removes an installed package. There is no background auto-update or automatic installation.

## Causal map

- Curated admission → candidate resolution → DSH preflight → compatible exact version → generated index → PR merge → stable raw URL: only reviewed, checked versions become discoverable.
- App start → official market bundle mounts → default-seeding plugin reads profile state → add once or leave unchanged → user source edits persist: default discovery does not override user ownership.
- User removes default → state record remains → later starts/upgrades do not re-add it: opt-out sticks.
- Index/source failure → Discover shows its error → Installed and built-in Official discovery continue: discovery failure does not become application failure.

## Assumptions to verify

- `pluginMarket.setIndexes` persists through the market row's Settings entry without fetching the index, and its volatile update is safe during the seeding plugin's activation.
- The existing default-bundle offer-once mechanism also prevents the market bundle from being re-enabled after a user disables it.
- Raw GitHub serves the final JSON without a redirect and DSH accepts the response.
- The official validator and install-target helper can be imported from the pinned runtime during generation and tests.

## Verification

- Unit-test candidate resolution, npm/Git identity checks, historical-version retention and removal, deterministic output, and rejection of unoffered versions.
- Validate the checked-in index with upstream `parseMarketIndex`; verify exact npm and Git install targets, especially that agent-router uses the gengwg repository rather than the unrelated npm package.
- Extend pipeline tests to prove incompatible or failed candidates never enter the generated index and `--apply` is the only path that copies it to the checkout.
- Unit-test first offer, existing-source idempotence, preservation of custom sources, no re-add after removal, malformed-state fail-closed behavior, and failed-write retry behavior.
- Run a real DSH profile with a loopback index to prove source persistence, Discover listing, and install confirmation without installing a package.
- Run the focused generator/profile tests, the upstream composition checks, and the complete `npm test` suite. Do not rely on the production URL being live during local tests.
