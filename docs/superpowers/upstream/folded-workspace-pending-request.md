# Upstream DSH request: aggregate pending interactions on folded Workspaces

**Destination:** https://github.com/deepseek-ai/deepseek-harness/discussions
**Status:** Draft; not submitted.

## Title

Show pending user interactions on collapsed Workspace rows

## Motivation

The Workspace browser's own README lists this as a known limitation: "Pending
user interaction is not aggregated into collapsed groups — a waiting row inside
a collapsed group lights no group-header indicator and becomes visible only
after that group is expanded."

When a Session needs an approval, plan review, or an answer, blocking work is
hidden if its Workspace is folded. A user scanning the sidebar sees an idle
Workspace row and has no reason to expand it, so a waiting Session can sit
unnoticed.

## Behavior

- A collapsed Workspace row should surface the strongest pending interaction
  among its visible Sessions, excluding archived rows.
- Use the existing warning dot and compact Session-row label for approval, plan
  review, and answer, replacing the row's normal resting metadata.
- In Workspace Tree mode, a collapsed ancestor should include pending
  interactions from nested Workspaces; an expanded row should not duplicate a
  visible child row's indicator.
- Keep the existing expanded behavior unchanged: Session rows already render
  their own pending state.

## Local workaround

`dsh-linux` applies a small runtime patch that derives the group-level pending
interaction in `tree.ts` and renders the warning badge on folded `ProjectRow`
headers. It is documented in `README.md` and is removed when upstream ships
equivalent aggregation.
