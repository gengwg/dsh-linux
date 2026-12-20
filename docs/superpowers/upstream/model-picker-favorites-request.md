# Upstream DSH request: favorites in the model picker

**Destination:** https://github.com/deepseek-ai/deepseek-harness/discussions
**Status:** Draft; not submitted.

## Title

Pinned Favorites (and Recent) sections for model pickers

## Motivation

The composer model menu and the `/model` popup both group models only by provider. Picking between a few frequently used models means reopening the list and scanning every provider. OpenCode's model dialog pins a **Favorites** section at the top with `*` markers and an `unfavorite` shortcut, so regular choices take one keypress.

The existing `conversation.input.model.label` slot can mark rows, and plugin-owned `options`/`pane` entries can add a separate favorites panel, but no documented slot lets a plugin pin, reorder, or group rows inside the shipped list. The `/model` popup uses a separate command-popup rendering API and does not consult the label slot at all.

## Behavior

- Provide a list-level extension or native favorites support so rows can be pinned above provider groups in both the composer menu and `/model` popup.
- A star toggle per row (mouse and keyboard reachable) adds or removes the model from favorites; favorited rows show `*`.
- Favorites persist in profile settings (provider/model ids only), shared by desktop and web clients on the same profile.
- Favorites appear in a **Favorites** section in catalog order; unavailable or signed-out models stay silently hidden while the stored favorite is preserved.
- The composer menu keeps the existing root control layout; the favorites section is focusable with the same Arrow/Tab/Enter/Escape behavior as provider rows.
- Optional follow-up: a **Recent** section ordered by last selection, as in OpenCode.

## Local workaround

`dsh-linux` currently registers a **Favorite models** root-menu entry and a plugin-owned panel that lists favorites and lets users toggle them; a label contribution adds `*` markers to composer option rows. A native list-level surface would let this local plugin, route, and settings section be removed.
