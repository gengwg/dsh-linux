# Session recap

## Intent

Show a short, Claude Code–style recap of a session: on demand with `/recap`, and automatically above the composer after each completed turn. The recap is an orientation aid, not a transcript and not a compaction.

## Goals and non-goals

- Add a `/recap` slash command that returns one plain-text line capped at 400 characters.
- Show an automatic `recap:` line above the composer after each completed turn.
- Never repeat a recap until another turn completes; clear it when the next turn starts.
- Use one auxiliary model request on the session's current route, with no appended user turn or history change.
- Do not add a settings toggle, persist recaps to the session log, or patch upstream packages.

## Design

The host plugin `dsh-linux-recap` registers `/recap` and `POST /api/dsh-linux-recap`. It reads the session log, builds a bounded plain-text transcript from human and assistant turns, and sends one auxiliary request with `purpose: 'recap'` to the route from the session's request context (or the agent's current model for `/recap`). The response is normalized to one line and cut at a word boundary at 400 characters. The request uses the lowest advertised reasoning effort and a short timeout.

The automatic route requires `auto: true` and a `lastMarker` different from the latest `turn/end` sequence. It returns `204` when there is nothing to show so the browser stays silent. The client plugin registers a `conversation.input.dock` entry: it observes the current session's running flag, requests a recap when a turn transitions from running to idle, stores the shown marker per session in memory, and clears the strip when the next turn starts. The browser request is best-effort; failures are ignored.

## Verification

Unit tests cover transcript extraction and bounds, output normalization, the auxiliary request envelope, `/recap` command behavior, route validation/minimum turns/dedupe, client API and timer controller, and slot registration. The end-to-end test proves `/recap` shows its result through the real Electron UI without adding a main-conversation model request.
