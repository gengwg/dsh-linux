# dsh-session-nav

Vendored from [gengwg/dsh-session-nav](https://github.com/gengwg/dsh-session-nav), version 0.1.0 at commit `0d909296a2f1ca1652aca70d004c7585ea37bf98`. The upstream MIT license is preserved in `LICENSE`.

Local integration changes also filter archived sessions through the `workspaces` service and suppress navigation while a menu is open even if focus remains on its trigger. Regression tests cover those changes and explicitly make sidebar order disagree with recency.

DSH for Linux installs this package through `dsh-linux-bundle`, so no separate plugin installation is needed.

| Keys | Moves to |
| --- | --- |
| Alt+Down / Alt+Up | next / previous session in sidebar order |
| Alt+Shift+Down / Alt+Shift+Up | next / previous workspace |

Navigation stops at either end instead of wrapping. With no rendered sidebar rows, sessions fall back to recency order, excluding blank sessions other than the current one and sessions with an origin. The keys work in the composer but not in dialogs, menus, list popups, composition, or with Ctrl/Meta held.

These are direct plugin key handlers, not editable DSH shortcut-service bindings, because Linux Web reserves arrow keys. `uiWorkspace` opens the selected session or workspace.

Run tests from the repository root with:

```sh
DSH_NODE_MODULES="$PWD/runtime/node_modules" node --test session-nav/test/*.test.mjs
```
