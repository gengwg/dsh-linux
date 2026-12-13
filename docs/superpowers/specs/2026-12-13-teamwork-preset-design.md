# Teamwork Preset Design

## Intent

Ship an optional **Teamwork** preset in dsh-linux for users who want Build plus Agent Teams, without changing the default behavior of Standard/Build or any existing session.

## Goals

- Teamwork has the same tools, persona, cursor delegation, and sandbox policy as Build.
- Selecting Teamwork enables Team mode for a new root session before its first model step, including sessions created with Teamwork already recorded in their header.
- Switching a plugin-enabled session to another preset disables Team mode again; manually enabled sessions are not disabled by preset changes.
- Standard and existing sessions keep their saved Team mode selection.
- Ship the preset in the default dsh-linux roster with Build still selected initially.

## Non-goals

- Do not set the Host-wide `agent-team.defaultEnabled` flag.
- Do not enable Team mode for subagent creation or resumed sessions.
- Do not change model selection, tool policy, or session storage behavior.

## Approaches

**Chosen: a Host-mounted activation plugin.** The Teamwork declaration otherwise clones Build exactly. A Host listener responds when `agent-preset/selected` names Teamwork and defers persistence until after that selection event returns, before the first prompt. A second listener handles startup Agents whose Session header already records Teamwork. The plugin tracks only sessions it enabled and turns Team mode off when one switches to another preset. Standard and Build never activate from this plugin.

A Host-wide `defaultEnabled: true` patch was rejected because it affects every new root session. A separate DSH profile was rejected because it would hide the choice behind a launch-time profile boundary instead of the existing preset menu.

## Parts

- `plugins/src/teamwork.js`: registers preset-selection and header-startup listeners, persists Team mode through the existing `agentTeams` service without nesting a Session flush, and reverses only its own activations on preset changes.
- `plugins/package.json`: exports the preset plugin.
- `bundle/scripts/gen-presets.mjs`: generates Teamwork from Build and places it directly after Build in the roster.
- `bundle/generated/presets.patch.yml`: regenerated output.
- Tests: plugin unit coverage, generated declaration coverage, and a real UI check that Teamwork receives `team_task_create` while Build does not.

## Verification

Run the focused plugin/generator tests, the real UI scenario, and the full `npm test` suite, distinguishing the three known npm-signature baseline failures from regressions. Do not commit or push unless explicitly requested.
