# Upstream DSH request: focus new approval cards

**Destination:** https://github.com/deepseek-ai/deepseek-harness/discussions
**Status:** Ready to submit; no matching request found in searches on 2026-12-12.

## Title

Focus new approval cards so Enter works without a mouse

## Motivation

When a tool approval appears, keyboard users must click **Allow once** or first
move focus to the approval detail region. The approval card already supports
`Enter` to allow and `Escape` to reject, but only after that region receives
focus; it never takes focus when the request opens.

This makes an otherwise keyboard-driven agent workflow stop at every approval.
The Linux wrapper currently adds a separate shortcut to focus the card, but the
same improvement belongs in the shared Web and Desktop UI.

## Behavior

Focus the approval detail region (`data-approval-scroll`) once when a new
request mounts in `packages/client/ui-approval/src/client/ApprovalCard.tsx`.
The existing handlers can then provide:

- `Enter`: allow once.
- `Escape`: reject.

Focus should move only once per request. If the user tabs or clicks elsewhere,
subsequent renders must not steal it back. A genuinely new request should take
focus again. Do not take focus from another text field or an open dialog;
users there need an explicit way to reach the approval. Existing guards for
editable controls, buttons, IME composition, and the pending-request lock
should remain unchanged.

Moving focus from the composer when an approval opens is intentional and gives
the request predictable keyboard behavior. Tests should cover initial focus,
allow and reject keys, no repeated focus after leaving the card, and focus on
the next request.
