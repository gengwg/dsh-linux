# Upstream DSH request: movable modal dialogs and resizable Settings

**Destination:** https://github.com/deepseek-ai/deepseek-harness/discussions
**Status:** Submitted as [Discussion #16259](https://github.com/deepseek-ai/deepseek-harness/discussions/16259) on 2026-12-21; no matching request found in searches. Resizable Settings was [added in a comment](https://github.com/deepseek-ai/deepseek-harness/discussions/16259#discussioncomment-20805112) on 2026-12-27.

## Title

Let Settings, Shortcuts and other modal dialogs be dragged aside

## Motivation

DSH centers its modal dialogs over a full-viewport mask and gives them no move
behavior. The Settings panel is 824×800 and the Shortcuts reference is 480×600,
so on a typical window they cover the conversation text the user is reading or
configuring. While changing a setting or a shortcut, the only way to read what
the dialog hides is to close it and reopen it after checking the page.

`Modal` (`packages/client/ui-primitives`) and the Settings shell
(`packages/client/ui-settings-general`) both render a fixed flex-centered
overlay. Neither exposes a drag surface, a movable position, or a non-centered
layout option.

## Behavior

- Make a modal dialog movable by dragging its header/title band, with a clear
  `grab` cursor over the draggable surface.
- Keep the dialog inside the viewport and clamp it back when the window
  resizes. A full-viewport dialog (for example Settings below 768px) can stay
  fixed because there is nowhere to move it.
- Leave buttons, links, inputs, editors and scrollable content alone: a drag
  starts only on non-interactive header space, and clicking a control inside
  the header keeps its own action.
- Preserve Escape and mask-click dismissal, focus handling and `useModalLayer`
  ownership. Moving the dialog is visual only; it must not change the active
  modal stack or let clicks fall through the mask.
- Reset or clamp a remembered position on the next open so a dialog can never
  reopen offscreen.
- Let Settings be resized from its edges and corners, with the opposite side
  staying in place, between a minimum size and the window. Keep the size when
  it is reopened. The edge grip belongs just outside the panel, because the
  options scrollbar runs flush with its right edge.

## Local workaround

`dsh-linux` ships a small first-party client plugin (`dialog-drag`, row id
`dialog-drag`) that delegates pointer drags on the top 64px of any
`role="dialog" aria-modal="true"` element to inline CSS `translate`, clamps
the offset to the viewport and restores the cursor/user-select styles when the
pointer is released. It resizes Settings with one style rule on its
`data-shortcut-modal="settings"` attribute. It never uses upstream CSS-module
class names.

It is documented to be removed when upstream ships equivalent movable dialogs
and a resizable Settings;
see `dialog-drag/README.md`.
