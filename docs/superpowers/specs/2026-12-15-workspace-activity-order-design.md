# Workspace activity ordering design

## Intent

Make active projects visible without manually dragging every Workspace ahead of quieter ones. The local feature should match the behavior requested in upstream Discussion #15783 and remain easy to retire when upstream implements it.

## Goals

- Reuse the existing **Manual / Last updated** choice for Sessions and Workspaces.
- In **Last updated**, rank each Workspace by the newest `Session.updatedAt` among its members, newest first.
- In **Workspace Tree**, preserve every ancestor/descendant relationship and apply the same ranking among siblings.
- In **Manual**, retain the Host-durable Workspace drag order. A Workspace drag selects Manual, as Session dragging already does.
- Keep the change local, tested end to end, and removable as one unit when upstream implements equivalent behavior.

## Non-goals and anti-goals

- No new menu, second ordering preference, dependencies, or Host data-model changes.
- Do not change Session timestamps, membership, pinning, archives, search, or flat-list behavior.
- Activity must never rewrite the Host's durable manual Workspace order.
- Do not reorder DOM nodes outside React or replace the complete Workspace browser.

## Behavior decisions

- Rank from `SessionSummary.updatedAt`, matching Session **Last updated** semantics: latest user prompt or steer, not every tool event.
- Consider every Workspace member, including archived members whose timestamps remain in the list snapshot.
- Empty Workspaces and members without summaries rank zero. Ties retain the incoming Host order, including stable placement of empty Workspaces.
- Sorting changes only the derived browser presentation. Workspace Tree sorts each sibling set through the same globally ranked projection without flattening the hierarchy.
- A Workspace drag in Last updated computes the complete desired post-drop order, applies it from last to first through the existing `insertBefore` mutations, and selects Manual using the current complete Session orders only after success. A failed sequence replays the original Host order before rethrowing. This keeps the drop meaningful and avoids leaving a partially updated baseline; automatic activity still never rewrites Host order.

## Approaches

1. **Targeted runtime patch (chosen).** Add a pure Workspace ranking helper to the shipped upstream source and call it from the existing ordered-Workspace projection. Patch the published client bundle to match, with idempotent exact anchors and fail-loud drift detection.
2. **Replace `sidebar.workspaces` through a local plugin.** Rejected: reproducing the browser's navigation, search, folding, menus, drag behavior, and subscriptions creates a much larger upstream fork.
3. **DOM-only reorder plugin.** Rejected: it fights React ownership and makes drag order and keyboard navigation disagree with application state.
4. **Wait for upstream.** Cleanest long term but supplies no local feature now.

## Upstream adoption and removal

Isolate the behavior in `scripts/patch-workspace-activity-order.mjs`, its focused tests, and explicit calls from development installation and the upgrade pipeline. The patch updates shipped `src/` and `lib/` together and rejects unknown source instead of silently shipping a partial change.

Track upstream Discussion #15783. On every upgrade, an unrecognized ordering implementation stops the candidate for review. Once an official release implements equivalent Workspace recency ordering, verify the actual behavior, then delete the patch script, its focused tests, both call sites, the added command in `pipeline/test/account-launcher-patch.test.mjs`, and this local behavior documentation in the same change. Do not keep a second ordering path active after upstream owns it.

## Verification

- Pure tests cover newest-member ranking, zero/unknown timestamps, deterministic ties, archived members, and sibling ordering.
- Patch tests cover source/bundle integration, idempotence, and rejection of changed upstream anchors.
- Desktop E2E covers prompt-driven Workspace promotion in both grouped and tree views, preservation of hierarchy, and Workspace drag selecting Manual.
- Run the focused tests, complete `npm test`, and repeat the relevant flow in the real desktop application.

## Constraints

- Match existing Node `node:test`, runtime-patch, and Electron/CDP conventions.
- No new dependencies and no commits or pushes unless separately requested.
