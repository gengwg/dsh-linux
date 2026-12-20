# Proposal: Automatic compaction controls in General Settings

## Motivation

DSH already provides automatic conversation compaction through `@deepseek-ai/dsh-compaction-basic`, but its policy is configurable only through composition YAML. Users who want to disable automatic compaction or tune when it starts must find the plugin configuration and edit a patch file.

This makes an important session-lifecycle feature hard to discover and adjust. It is especially noticeable with smaller context windows or routed models, where output reservation and headroom can make compaction start much earlier than the nominal 80% threshold suggests.

I propose exposing shared compaction defaults in **General Settings → Chat experience**. This is a UI and persistence proposal, not a request to change the compaction algorithm or history format.

## Current configuration

The [compaction-basic configuration](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/compaction/compaction-basic/README.md#tuning-when-condensation-starts) already supports:

- `auto: true` — automatic pressure compaction and overflow recovery; `false` selects manual-only operation while retaining `/compact`.
- `thresholdRatio: 0.8` — the nominal context-window fraction used for pressure compaction. Provider-confirmed overflow recovery bypasses this threshold.
- `headroomTokens: 65536` — additional pressure headroom beyond the routed output reservation.
- `retainRatio: 0.16` — during pressure compaction, retain `floor((W − O) × retainRatio)` tokens of the newest conversation. Overflow recovery bypasses this retention policy.

For context window `W`, output reservation `O`, and headroom `B`, the effective pressure trigger is:

```text
floor(min(W × thresholdRatio, W − O − B))
```

Exact provider/model `modelPolicies` can override `thresholdRatio`, `headroomTokens`, and retention (`retainRatio` or `retainTokens`), but not `auto`.

## Proposed UI

Add an **Automatic compaction** row with these shared controls:

1. **Enabled** — default on, applied consistently to every shipped preset. Off clearly states that automatic pressure compaction and overflow recovery are disabled, while `/compact` remains available.
2. **Trigger at context window (%)** — default 80.
3. **Headroom (tokens)** — default 65,536.
4. **Keep recent context (%)** — default 16, calculated from `W − O` during pressure compaction.

Show the pressure-trigger formula as helper text. Where the active model has enough capacity information, also show the resolved token threshold so the percentage is not misleading.

Headroom should be part of the initial UI rather than hidden behind YAML: omitting it would make the displayed threshold incomplete for many model routes.

## Composition and persistence

In the Web composition, the root `compaction-basic` entry is disabled and each agent preset mounts an isolated backend. “Shared defaults” therefore means a policy layered into every shipped preset, not an edit to the disabled root entry.

- Use the existing Host configuration infrastructure and profile patches; do not add a second preference store.
- Reuse the existing compaction validation. Retention must remain below the trigger, and the resolved token budget must be valid for the selected model.
- Keep `modelPolicies`, summarization routing, retry counts, and absolute `retainTokens` in YAML for now.
- When the active route overrides threshold, headroom, or retention through `modelPolicies`, identify those overridden fields beside the shared controls. **Enabled remains global** and is not overridden per model.
- If global `retainTokens` is configured, disable the percentage control with an explanation that retention is YAML-managed. Never persist both retention forms or silently delete the absolute value.

For the first version, I recommend ordinary configuration edits through the full configuration-editor path, with explicit Loader remount or restart behavior for existing sessions. A `configForms` implementation would instead require making the exposed fields volatile and defining their live-update behavior, including reconstructing the automatic listeners when `auto` changes. The UI must state which lifecycle applies; it should not imply an immediate effect without one.

## Acceptance cases

- Every shipped agent preset receives the saved defaults; editing only the disabled root entry does not count.
- The behavior for already-running sessions is defined and tested: Loader remount with the new values, or an explicit restart requirement.
- Each control reads and writes the intended preset configuration and survives reload.
- Invalid combinations are rejected with an actionable message before they can break plugin loading.
- Disabling automatic compaction leaves manual `/compact` available and does not silently leave overflow recovery enabled.
- A route with overridden numeric fields is identified in the UI, while the Enabled control remains global.
- A globally configured `retainTokens` disables the percentage control, and no write produces both retention forms.
- Defaults and behavior are unchanged for users who do not open the controls.
- No changes are required to compaction events, checkpoint framing, or model history.

## Related work

[#1495](https://github.com/deepseek-ai/deepseek-harness/discussions/1495) proposes overriding a session's **context-window capacity**. That determines the `W` used by compaction; this proposal configures the persistent compaction policy itself. The two controls would be complementary and should use consistent terminology.

Would this fit General Settings? For the first version, would maintainers prefer ordinary configuration edits with remount/restart semantics, as proposed, or volatile fields with live updates?
