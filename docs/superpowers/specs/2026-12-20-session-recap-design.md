# Session recap

## Intent

Show a short, Claude Code–style recap of a session: on demand with `/recap`, and above the composer after returning to the app following a few minutes away. The recap is an orientation aid, not a transcript and not a compaction.

## Goals and non-goals

- Add a `/recap` slash command that returns one plain-text line capped at 400 characters.
- Show an automatic `recap:` line above the composer after the app has been unfocused for at least three minutes, when the session has at least three human turns and the current turn is idle.
- Never repeat a recap until another turn completes; clear it when the next turn starts.
- Use one auxiliary model request on the session's current route, with no appended user turn or history change.
- Do not add a settings toggle, persist recaps to the session log, or patch upstream packages.

## Design

The host plugin `dsh-linux-recap` registers `/recap` and `POST /api/dsh-linux-recap`. It reads the session log, builds a bounded plain-text transcript from human and assistant turns, and sends one auxiliary request with `purpose: 'recap'` to the route from the session's request context (or the agent's current model for `/recap`). The response is normalized to one line and cut at a word boundary at 400 characters. The request uses the lowest advertised reasoning effort and a short timeout.

The automatic route requires `auto: true`, at least three human turns, and a `lastMarker` different from the latest `turn/end` sequence. It returns `204` when there is nothing to show so the browser stays silent. The client plugin registers a `conversation.input.dock` entry: it arms a three-minute timer on `blur`/`visibilitychange` when no turn is running, requests a recap while away (or on return if the timer was throttled), stores the shown marker per session in memory, and clears the strip when a turn starts. The browser request is best-effort; failures are ignored.

## Verification

Unit tests cover transcript extraction and bounds, output normalization, the auxiliary request envelope, `/recap` command behavior, route validation/minimum turns/dedupe, client API and timer controller, and slot registration. The end-to-end test proves `/recap` shows its result through the real Electron UI without adding a main-conversation model request.
