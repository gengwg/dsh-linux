# Model picker favorites design

## Intent

Let dsh-linux users pin favorite models and reach them from the composer model picker without changing upstream packages. OpenCode shows a pinned **Favorites** section with `*` markers; DSH's model menu exposes no list-level slot, so this change builds a favorites panel and row markers from the documented `conversation.input.model.*` slots.

## Goals

- Persist favorite provider/model pairs in the shared Linux settings file.
- Show a **Favorite models** entry in the root model menu with the saved count.
- Open a panel whose default view lists the favorites in catalog order for one-click selection, and whose manage view lists the catalog grouped by provider with a star toggle per row.
- Mark favorited rows in the composer model list with a leading `*`.
- Keep selection in the existing per-session `ModelDirectory`, so the pane and `/model` share current, pending, and error state.
- Validate reads and writes at the Host boundary; serialize client writes; roll back optimistic toggles on failure.
- Test settings, route, client store, slot registrations, and UI behavior.

## Non-goals

- No pinned sections inside the provider-grouped model list (needs upstream support; request filed in `docs/superpowers/upstream/model-picker-favorites-request.md`).
- No Recent list, per-session favorites, cross-machine sync, or favorites UI in the `/model` command popup.
- No upstream source patch and no changes to model selection, reasoning effort, or catalog loading semantics.
- No new dependencies.

## Constraints and invariants

- `~/.config/dsh-linux/settings.json` is the only persisted source, under `modelFavorites.favorites`, an ordered array of `{ provider, model }` objects. Provider and model ids are preserved verbatim.
- Validation: object with exactly `favorites`; array of at most 50 entries; each entry an object with exactly nonempty `provider` and `model` strings of at most 200 characters; no duplicate provider/model pairs. Invalid stored content falls back to an empty list with a logged warning, matching the other settings sections.
- Favorites are profile-wide; every browser/desktop client on the same profile sees the same list.
- The Host route uses the existing shared connection and settings file lock.
- Only `conversation.input.model.options`, `.pane`, and `.label` documented slots are used. `label` is a `single` slot: this plugin contributes it, so it reproduces the catalog name and optional `Tag` badge for trigger, root-menu, and option placements. The dynamic client facade assigns each registration a page-local shadowing priority; this plugin assumes it is the only label contributor, since a second contributor's priority would decide which one renders.
- The entry and pane stay hidden when the session does not allow model selection (addressed non-continuable subagents) or when `modelDirectories` is unavailable. Other dsh-linux client features keep working without model selection.
- Toggle writes are serialized; a failed write restores the previous favorites and reports the failure through the menu toast.
- Selecting a model uses `ModelDirectory.select`; success dismisses the menu, failure reports the error and keeps the pane open.

## Approaches

### Chosen: plugin-only panel plus label markers

Add a host route and settings schema, then register three slot contributions in the existing `plugins/src/client.js` module. Favorites stay separate from selection state; the panel reads the shared directory store for catalog and current selection. No upstream patch, no new client package.

### Rejected: pinned sections inside the provider list

OpenCode's exact layout requires a list-level extension or a local patch to `ModelSelect.tsx` and its hashed CSS. It would track upstream internals across upgrades and conflict with the repository rule to prefer documented surfaces and raise gaps upstream first.

### Rejected: browser-local storage

`localStorage` would be simpler but would not match the profile-wide Linux settings file used by the other dsh-linux settings, and would not survive profile resets or apply to the desktop and web clients consistently.

## Causal map

1. **Settings file** (`settings.cjs`): `modelFavoritesSettingsStatus` reads and validates; `writeModelFavoritesSettings` validates and writes via the existing lock and merge.
2. **Host route** (`plugins/src/model-favorites.js`, mounted by `bundle/cordis.patch.yml`): `GET /api/dsh-linux-settings/model-favorites` returns `{ favorites, invalid? }`; `PUT` accepts `{ favorites }`, returns `{ saved: true, modelFavorites }`, and maps validation failures to 400.
3. **Client API and store** (`client.js`): `createModelFavoritesApi` talks to that route. The module-scoped store loads once at startup, refreshes after failures, and serializes toggles with optimistic updates and rollback.
4. **Label slot** (`conversation.input.model.label`): reads the store; renders name + badge exactly like the built-in fallback and prepends an `aria-hidden` `*` on favorited `option` rows.
5. **Options slot** (`conversation.input.model.options`): renders a root `menuitem` with the count and `data-model-menu-pane="dsh-linux-model-favorites"`; opens the pane with the localized title.
6. **Pane slot** (`conversation.input.model.pane`, key `dsh-linux-model-favorites`): favorites view lists favorited catalog models; manage view lists all catalog models grouped by provider with select rows and star switches. Both views read `ctx.modelDirectories.directoryFor(sessionId)` and call its `select`.

Selection changes flow back through `ModelDirectory` to the composer seat and `/model` popup; toggling favorites changes only step 3, and its store snapshot drives steps 4–6.

## Assumptions and verification

- The installed upstream slot contracts (owner props, list/keyed/single registration, `data-model-menu-pane`, `role=switch` focus navigation) matched the rc.4 sources; client unit tests pin the registration shapes and the real-app end-to-end test passes after `scripts/dev-install.sh`.
- `ctx.get('modelDirectories')` resolves from the existing client plugin context once the model-selection package has declared its slots; the real-app test opens the pane and reads the catalog through it. If it is missing, the plugin omits the model entries.
- `ctx.sessions.subagentAddress(sessionId)` exists and returns `{ mode }`; it matches the model-selection package's `modelSelectable` check, unit tests cover addressed children, and the real-app test covers a root session.
- Reproducing name + badge with primitives `Tag` is unit-tested for trigger, root-menu, and option placements; a badged catalog model was not available in the end-to-end mock provider. If upstream changes the fallback markup, this label contribution must be updated or removed.
- `/model` popup and trigger accessible names keep the plain catalog name (upstream behavior); this feature intentionally does not reach them.
- Settings writes from two clients are last-write-wins; no merge protocol is added.

## Verification

- `npm --prefix plugins test` covers settings validation/status, route status codes, store load/toggle/rollback/serialization, API calls, slot registrations, label/summary/pane rendering, and cleanup.
- `node --test --test-concurrency=1 test/e2e/model-favorites.test.mjs` runs the real desktop app: favoriting through the pane persists to `settings.json`, `*` marks the model row, and reopening the menu shows the pinned row; a second app launch preloads saved favorites and shows the count before the pane is opened.
- `node --test bundle/test/*.test.js shell/test/*.test.js` and `dsh --profile linux --dump-config` confirm the new host row mounts and the bundle stays valid.

## Retirement

When upstream ships native favorites (pinned sections or a list-level extension covering both the composer menu and `/model` popup), remove the local route, settings validation, client slot registrations, CSS, and tests together, and archive this design plus the upstream request. The stored `modelFavorites` field can be dropped without migration unless upstream adopts the same shape.
