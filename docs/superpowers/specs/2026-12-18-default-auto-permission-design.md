# Default fresh sessions to Auto review

## Intent

DSH Linux starts each fresh root session with the experimental `auto` permission preset. Auto runs tools with full host access after same-model review; denied calls still use the normal approval flow. This can allow unsafe actions, deny useful work, and consume extra tokens.

## Goals and non-goals

- Mount upstream Auto review in the default DSH Linux composition.
- Select Auto after upstream permission initialization only for fresh, unseeded root agents.
- Preserve seeded fork, side-conversation, and rewind policies.
- Preserve resumed, cleared, compacted, and delegated-child session behavior.
- Let users switch an existing session away from Auto.
- Do not change the current session, upstream's General-settings UI, or upstream packages.

## Approaches

1. **Linux creation hook (chosen).** A small host plugin listens to `agent/created` and selects Auto only when `source === 'startup'` and the session is not a subagent. This uses the public permission service and keeps the change local to DSH Linux. The upstream default-permission selector remains unchanged and does not represent this distribution-level default.
2. **Upstream-style default preset patch.** Teach permission presets, settings, UI, and plugin-unload behavior that Auto can be a default. This is more coherent upstream but has a much larger diff and upgrade-maintenance cost, so it is out of scope.

## Design

Add `dsh-linux-plugins/default-auto` and mount it together with `@deepseek-ai/dsh-experimental-auto-review`. The creation listener runs after the base permission service's prepended initialization, then calls `permissionPresets.set(session, 'auto')`. Other creation sources and subagents return without writes. A user patch can disable the Linux row to recover upstream defaults.

## Verification

A unit test first proves the listener is absent before implementation, then verifies fresh root selection and the resume/clear/compact/subagent exclusions. Bundle tests verify both plugin rows are mounted. Run the focused tests and the complete `npm test` suite; review the final diff before opening the PR.

## Assumptions

- `startup` is the correct public lifecycle boundary for newly created agents; `resume`, `clear`, and `compact` must not be rewritten.
- The bundle activates Auto review before agents can be created, so selecting Auto cannot race its registration.
- Selecting Auto at creation needs no model-visible approval-policy switch notice because no model turn has started.
