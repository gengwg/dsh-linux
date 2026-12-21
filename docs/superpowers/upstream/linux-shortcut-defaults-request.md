# Upstream DSH request: Linux Web desktop shortcut defaults for Electron hosts

**Destination:** https://github.com/deepseek-ai/deepseek-harness/discussions
**Status:** Draft; not submitted.

## Title

Let an Electron host give Linux Web dsh's desktop shortcut defaults

## Motivation

DSH's shortcut service resolves defaults per `desktop`/`web` runtime and
`macos`/`windows`/`linux` platform. The Linux Web profile intentionally leaves
the desktop shortcuts unbound because a plain browser keeps them, and its
allowlist accepts only `Mod+/`, `Mod+Shift+,` and `Mod+Shift+.`.

The DSH for Linux app wraps the official web app in an Electron window, where
those desktop keys reach the page. Without defaults, Settings > Keyboard
shortcuts shows no keys for new session, search, sidebar, workspace, rename,
fork, archive, settings or local-open, and the allowlist rejects recording
them. Every host has to patch the shortcut service or bypass it with direct
`keydown` handlers that never appear in Settings.

## Behavior

- Give an Electron-hosted web app a way to declare the Linux desktop profile,
  or let the host opt into a documented set of extra Linux Web defaults and
  recordable combinations.
- Suggested defaults for the embedded web app: Ctrl+N (new session), Ctrl+B
  (left sidebar), Ctrl+K (search sessions), Ctrl+O (add workspace),
  Ctrl+Alt+G (rename session), Ctrl+Alt+F (fork session), Ctrl+Shift+, (archive
  session), Ctrl+, (settings), Ctrl+Alt+O (open locally) and Ctrl+Alt+B
  (right sidebar).
- Keep plain-browser Linux Web restrictions unchanged: a browser still keeps
  Ctrl+N, Ctrl+K and Ctrl+O, so only an Electron host should receive these
  defaults.
- Do not require a fork of the shortcut service or direct DOM key handlers to
  make the keys editable in Settings.

## Local workaround

`dsh-linux` ships `scripts/patch-linux-shortcuts.mjs`, which patches the
installed `@deepseek-ai/dsh-client-shortcuts` runtime to add the `web:linux`
defaults above and allow their normalized combinations on Linux Web. It is
documented to be removed when upstream provides an Electron-host mechanism or
declares equivalent Linux Web defaults; see the Desktop keys section of
`README.md`.
