# Upstream DSH request: browser-style back/forward navigation history

**Destination:** https://github.com/deepseek-ai/deepseek-harness/discussions
**Status:** Draft; not submitted.

## Title

Browser-style back/forward history across sessions and global panels

## Motivation

DSH has no URL routing or navigation history: switching sessions or opening a whole-page panel (Plugins, Schedules, and plugin-contributed panels) replaces the current view and drops the previous location. There is no action to return to the previous page, and no built-in shortcut for it.

The Linux Web shortcut profile also reserves `ArrowLeft`, `ArrowRight`, and `Backspace`, so `Alt+←`/`Alt+→` and Backspace cannot be assigned through Settings on Linux even if a history command existed. Two community plugins add their own history stacks (`dsh-client-ui-history-nav` and `dsh-nav-history`), which shows the demand but leaves the behavior outside the shared client and dependent on the key reservation workaround.

## Behavior

- Record visited main-view locations: sessions (including subagent/member sessions) and global main panels, in visit order, with no duplicate consecutive entries and a bounded stack.
- Provide a **Back** and **Forward** action with default bindings: `Alt+←`/`Alt+→` on Windows and Linux, `⌘[`/`⌘]` on macOS, and optionally non-editing `Backspace` as Back. These should be ordinary shortcut-service commands once Linux Web permits arrow/Backspace bindings, so users can rebind them in Settings.
- Restoring a location should call the existing navigation services (`uiWorkspace.openSession` and `layout.selectPanel`), restore the session behind a panel, and drop stale entries whose session was archived or whose panel is no longer registered.
- Backspace must never navigate while an input, textarea, select, contenteditable editor, or terminal owns focus; Alt+←/→ must not override Option-word-movement in editable fields on Apple platforms.
- Track only the main view; right-sidebar tabs, dialogs, in-session view tabs, and scroll position stay out of the stack.

## Local workaround

`dsh-linux` ships a small first-party client plugin (`history-nav`, row id `history-nav`) that uses a direct `keydown` listener like its `session-nav` plugin, since the Linux Web shortcut service rejects these keys. It keeps the history in memory for the page lifetime, exposes no UI, and is documented to be removed when upstream ships equivalent history navigation and Linux key bindings.
