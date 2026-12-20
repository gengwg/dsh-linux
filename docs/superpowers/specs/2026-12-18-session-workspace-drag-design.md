# Drag Sessions Between Workspaces

## Intent

Let a user drag an existing, inactive Session onto another Workspace folder. For
example, dropping **Weather and travel** from `projects` onto `dsh-linux` moves
the Session and makes `dsh-linux` its working directory for future file and tool
operations. The user chose a real workspace move, not sidebar-only grouping.

## Goals

- Accept a Session drop on a different Workspace header in grouped and tree views.
- Change the effective working directory and Workspace membership together.
- Preserve the Session, its history, pin state, and original immutable header.
- Persist the deliberate assignment across restart.
- Refuse a move while the Session or its descendants have active work.
- Show a target highlight while dragging, expand the target after success, and
  report failures with the existing Workspace toast.

## Non-goals

- Moving files or rewriting Session history.
- Changing the original `SessionHeader.cwd` or moving persistence directories.
- Regrouping automatically for ordinary worktree or execution-host changes.
- Dragging blank or archived Sessions, copying references, or reordering Workspaces.
- Adding a separate folder taxonomy or a second move API.

## Constraints and assumptions

- The current effective directory is owned by `WorkingDirectoryService`; future
  tool calls and the write boundary follow it, while existing processes keep
  their old directory.
- Workspace records currently filter membership against the immutable header
  directory. A deliberate move therefore needs an explicit durable exception.
- The existing `workspace/insertSessionBefore` command already names a target
  Workspace, Session, and optional anchor. Extending it avoids a parallel client
  and wire API.
- Implementation starts from `origin/main` (0.3.0-rc.4) in a separate worktree.
  The running rc.3 GUI is not modified or restarted without confirmation.

## Approaches

1. **Real move through the existing insert command (chosen).** When the target
   does not already own the Session, resolve even an inactive Session to its
   Agent, check activity, set its effective directory, and save explicit moved
   membership. Same-Workspace calls remain reorder-only. This gives one command
   one clear meaning: insert a Session into a Workspace at a position.
2. **Sidebar-only assignment.** Rejected by the user and misleading because file
   access would remain in the old Workspace.
3. **Fork into the target.** Rejected because it creates a different Session and
   abandons the requested identity-preserving move.

## Causal map

`Session row drag` -> `Workspace header drop target` -> existing Client
`workspaces.insertSessionBefore` -> Host `WorkspaceCommands` -> activity check
and `WorkingDirectoryService.set` -> `WorkspaceRegistry.moveSession` -> durable
source/target Workspace records -> existing Workspace stream -> sidebar shows
the Session under the target -> reload reconstructs the same membership.

Changing the directory also updates the Session's existing working-directory
projection and sandbox root. It does not directly reorder the Workspace list or
change any other Session.

## Durable model

Add `movedSessionIds` to each Workspace record, defaulting to empty for existing
records. Membership accepts an id when either its canonical header directory
matches, as today, or the record explicitly lists it in `movedSessionIds`.

`WorkspaceRegistry.moveSession` serializes with other registry mutations. It
prepends the Session to the target, records the explicit move, removes it from
every other Workspace account, and preserves order within unaffected accounts.
Validation permits crash-left duplicate raw accounting only when exactly one
record carries the explicit move; the normal projection and later mutation
prune stale source accounting. Deleting a Workspace keeps its existing behavior.

Only this explicit marker changes membership validation. Ordinary calls to
`WorkingDirectoryService.set` for worktrees or execution hosts do not regroup a
Session.

## Host operation and failure behavior

Extend `WorkspaceCommands.insertSessionBefore`:

- If the target already accounts the Session, keep the current reorder path.
- Otherwise require the target Workspace and an ordinary resolvable Session,
  including a cold Session.
- Reuse `workspace/session-activity`; any active turn, child, job, or schedule
  rejects before either directory or membership changes.
- Save the previous effective directory, set the target directory, then move
  membership. If membership fails, best-effort restore the previous directory;
  report rollback failure rather than claiming success.
- Return the updated target through the existing result and publish both sides
  through the existing Workspace feed.

The Client service needs no new Remote namespace or method. The Workspace UI
plugin passes the existing operation into its browser and adds a localized move
failure toast.

## Drag interaction

- Keep same-Workspace drag reorder unchanged.
- A real Workspace header becomes a move target only for a dragged Session from
  a different Workspace and only when access permits the insert operation.
- Highlight that header; do not auto-expand during hover.
- On drop, clear transient drag state once, invoke the Host move, and expand the
  target after success so the moved row is visible.
- Keep drops on composers as Session-reference copies, and drops outside a
  Workspace as no-ops.

## Verification

- Registry tests: cold Session move, explicit membership after restart, source
  cleanup, target ordering, and no regroup from unrelated directory changes.
- Host command tests: inactive Session resume, active-work refusal, directory
  update, and rollback when membership fails.
- Browser tests: cross-Workspace target acceptance and unchanged same-Workspace
  reorder behavior.
- Electron end-to-end: drag a Session between two real Workspaces, verify the
  row and its target expansion, reload and verify persistence, then run a real
  command that writes in the target directory.
- Run the focused tests first, then `npm test` before opening a pull request.

## Rollout

Implement in an isolated branch from `origin/main`, preserving the current dirty
checkout. Do not commit, push, install, or restart the running GUI unless the
user asks. The final report will distinguish test-app verification from any
change to the currently running installation.
