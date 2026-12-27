# dsh-dialog-drag

Drag a DSH modal dialog by its header to move it aside and keep the page
behind it readable. Installed through `dsh-linux-bundle`, so no separate plugin
installation is needed.

DSH centers Settings, Shortcuts, and its other `Modal` dialogs over a
full-viewport mask and leaves them fixed. While changing a setting you often
need to read the conversation behind the dialog; this plugin lets you drag the
dialog's top header band out of the way instead of closing and reopening it.

- Works for any `role="dialog" aria-modal="true"` element: the Settings panel,
  the Shortcuts reference, confirmation dialogs and feature dialogs.
- The top 64px header band is the drag surface. Buttons, links, inputs,
  textareas, selects, ARIA controls and scrollable areas inside it keep their
  own pointer behavior; the body below the header never starts a drag.
- The dialog stays inside the viewport with an 8px margin and is clamped back
  inside when the window resizes. Each open dialog has its own position; closing
  and reopening starts centered again.
- Settings can also be resized: drag any edge from just outside the panel, or a
  corner. The opposite side stays in place, and the size is kept when Settings
  is reopened, until the app restarts. Below 768px Settings fills the window and
  cannot be resized.
- The pointer cursor changes to `grab` over the draggable header and to a resize
  arrow over the Settings edges. The plugin changes only inline
  `translate`/cursor styles and one style rule for the Settings size, and uses
  no upstream CSS-module selectors, so it survives upstream style hashes.

Package tests under `test/` cover the client behavior and upstream source
contracts; the upgrade pipeline runs those contract guards against each
candidate DSH release before shipping, which is why the `engines.dsh` range is
wider than one exact version. The real desktop end-to-end test is
`test/e2e/dialog-drag.test.mjs` at the repository root and runs through the
root `npm run test:e2e` suite.

Remove this package, its bundle dependency and row, its tests, and its README
paragraph when upstream DSH ships movable and resizable dialogs. The draft upstream request is
in [`docs/superpowers/upstream/movable-dialogs-request.md`](../docs/superpowers/upstream/movable-dialogs-request.md).

License: [MIT + NO CLAUDE](LICENSE).
