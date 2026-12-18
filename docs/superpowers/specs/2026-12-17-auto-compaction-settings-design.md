# Automatic compaction settings design

## Intent

Let dsh-linux users inspect and change the shared automatic-compaction policy from **General Settings → Chat experience** instead of editing generated preset YAML. The local UI proposal does not wait for upstream Discussion #16006.

## Goals

- Expose `auto`, `thresholdRatio`, `headroomTokens`, and `retainRatio` in one settings row.
- Default to `true`, `0.75`, `65536`, and `0.16` respectively.
- Apply the saved policy consistently to Build, Teamwork, Review, Debug, Research, and conditional On-call presets.
- Preserve unrelated settings and upstream compaction configuration.
- Validate writes at both browser and Host boundaries.
- Tell the user exactly how to apply changes: Quit with **Stop tasks and quit**, then relaunch.
- Test persistence, validation, preset generation, composed configuration, and the settings UI.

## Non-goals

- No upstream source changes or compaction algorithm changes.
- No per-model policy editor, summarization routing, retry controls, or absolute `retainTokens` control.
- No live update claim and no “Restart now” button.
- No new session or ordinary Restart behavior changes.

## Constraints and invariants

- `~/.config/dsh-linux/settings.json` is the only persisted source for this local policy.
- Each generated preset owns an isolated `compaction-basic`; the Web root entry is disabled.
- Generated presets read the policy through `!!js` at Host boot. Existing Agents and ordinary Restart do not re-evaluate it.
- `auto` is boolean; ratios are finite numbers in `(0, 1]`; `retainRatio < thresholdRatio`.
- This UI does not expose `maxTokens`, so `headroomTokens` must be a positive integer. Zero would make the inherited summary cap invalid.
- A large headroom can still be invalid for a particular model. The UI explains this rather than claiming route-specific validation.
- If upstream introduces `retainTokens`, preset generation throws a versioned structural-drift error rather than emitting mutually exclusive `retainRatio` and `retainTokens`.
- If the initial settings read fails, controls and writes stay disabled until an explicit Retry succeeds; defaults cannot overwrite an unseen saved policy.
- `auto: false` disables automatic pressure compaction and overflow recovery; manual `/compact` remains mounted.
- Do not patch upstream package sources. Local route, locale, slot, and Host row IDs must be dsh-linux-specific so an upstream equivalent feature cannot collide.
- Preset generation must spread existing upstream compaction config before adding local expressions and fail loudly if the expected nested rows move. The upgrade pipeline must regenerate and test the new upstream shape before accepting a pin.

## Approaches

### Chosen: existing settings store, Host route, generated expressions

Extend `settings.cjs` with policy reading and validation. Add a Host fetch route that reads and replaces only the `compaction` section. Add a client row using the existing handwritten browser module. Generate preset expressions that read the same settings file.

This uses existing dsh-linux mechanisms, preserves one source of truth, and requires no upstream patch.

### Rejected: volatile `configForms` with live updates

The compaction fields are not volatile, nested preset rows do not form one editable root namespace, and changing `auto` requires listener reconstruction. This would add complexity and still not deliver correct live updates.

### Rejected: patch upstream native settings and compaction packages

Runtime source patches would track more upstream internals and create upgrade drift without improving the local user outcome.

## Implementation shape

1. **Shared policy:** `plugins/src/settings.cjs` and its ESM view expose defaults, validated reading, and validated writing.
2. **Host boundary:** `plugins/src/settings.js` registers GET and PUT under `/api/dsh-linux-settings/compaction`; `bundle/cordis.patch.yml` mounts it.
3. **Preset application:** `bundle/scripts/gen-presets.mjs` moves the shared `SETTINGS` expression above `adapt()` and adds the four expressions to every nested `compaction-basic`; regenerate `bundle/generated/presets.patch.yml`.
4. **Browser UI:** `plugins/src/client.js` registers the Chat experience row, English and Chinese copy, staged controls, Save changes, validation errors, and the full-Host-restart instruction. Include disposal in existing cleanup.
5. **Tests:** add focused Host, client, settings, generator, and composed-profile coverage before each implementation step where practical. Verify actual configuration in a fresh Host, not only the saved JSON.
6. **Upgrade safety:** exercise the generator against the pinned upstream preset and the repository's upgrade-generation checks. A future upstream native settings row can coexist with the uniquely named local row until the local one is removed; settings.json needs no migration.

## Builder decisions

Keep the UI visually consistent with existing General Settings rows: native text/number inputs, the shared Switch and Button primitives, one explicit Save action, and no new visual theme. Reuse the existing JSON protocol conventions without changing the session-import protocol’s selection-specific behavior.

## Product research

- [Claude Code](https://code.claude.com/docs/en/settings-reference#autocompactenabled) and [OpenCode](https://opencode.ai/docs/compaction/) keep manual compaction available when automation is off. This implementation preserves `/compact` independently.
- [OpenCode’s buffer](https://opencode.ai/docs/config/#compaction) represents free space, not the trigger itself. The UI therefore states the complete pressure formula and warns that more headroom means earlier compaction instead of presenting two independent knobs.
- [Gemini CLI](https://geminicli.com/docs/reference/configuration/) marks compaction settings as requiring restart. The local UI is equally explicit about the full Host replacement rather than implying an ordinary shell Restart works.
- [CoreWeave’s agentic-workflow guidance](https://builders.coreweave.com/blog/agentic-workflows-in-production-mechanisms-trade-offs-costs-and-design-patterns) notes the cache tradeoff from compaction and pruning. That is a cost/latency consideration, not a reason to change the approved local defaults.

There is no cross-product default worth calling an industry standard. Keep the approved percentage-based retention because it matches the existing DSH config, and define its denominator as context window minus output reserve rather than adopting another product’s absolute token budget.
