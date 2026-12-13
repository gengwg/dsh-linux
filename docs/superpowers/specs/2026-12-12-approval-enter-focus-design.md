# Approval Enter Focus Design

## Intent

Let a Linux user approve a newly displayed tool approval with one `Enter`,
instead of reaching for the mouse or first pressing `Ctrl+Shift+A`.

## Goals and non-goals

- Focus each newly rendered approval once, unless another editor or dialog is
  active, then run DSH's existing keyboard behavior: `Enter` allows once and
  `Escape` rejects.
- Keep `Ctrl+Shift+A` as an explicit way back to the approval.
- Do not change approval policy, add a global `Enter` handler, or repeatedly
  steal focus after the user moves focus elsewhere.
- Submit the same focus behavior as an upstream DSH feature request.

## Approaches

- **Chosen: Linux auto-focus.** A `MutationObserver` in the existing injected
  page-key script focuses each new `[data-approval-scroll]` once. This is small,
  uses upstream's keyboard handler, and ships independently of upstream.
- **Upstream auto-focus.** The same behavior belongs in `ApprovalCard.tsx`
  long term, but requires an upstream release before Linux users receive it.
- **Global Enter handler.** Rejected: it duplicates upstream decision logic and
  could approve while the user is typing in the composer.

## Tradeoff and verification

A new approval takes focus from the composer once, as a modal dialog would. It
does not interrupt another text field or an open dialog; `Ctrl+Shift+A` remains
available there. The end-to-end tests prove the guards, one-shot focus, plain
`Enter`, and that leaving the approval prevents `Enter` from approving. No new
dependency is introduced.
