# Proposal: Queue `/compact` for idle instead of rejecting it

## Summary

Allow `/compact` submitted while an agent is mid-turn to become one ordered, cancellable maintenance request. Run it after previously accepted work, before work accepted after the command, and report its queued state immediately.

If compaction is already active or pending, coalesce the request instead of scheduling another compaction.

## Current behavior

`/compact` immediately calls `compactNow()`, which calls `agent.runMaintenance()`. When a turn or another maintenance task owns the agent, admission fails and the user sees:

> Compaction is unavailable because this process has an active compaction, or the agent is not idle.

The command is therefore idle-only, even though ordinary prompts already have ordered admission and prompts submitted during compaction wait for it to finish.

This makes a routine request depend on timing. A UI-side retry is not a good substitute: observing idle and claiming maintenance are separate operations, so another waking prompt can win the race. Retries can also starve under continued input and would need to be duplicated by every command adapter.

## Proposed semantics

1. **Preserve acceptance order.** A queued `/compact` runs after turns and maintenance accepted before it, and before waking input accepted after it.
2. **Use one admission order.** Extend the agent's existing admission/FIFO model with a maintenance item. Do not add a UI polling loop or an independent command queue.
3. **Claim atomically.** The agent loop owns the transition from queued request to idle maintenance, so a new prompt cannot slip between an idle observation and `runMaintenance()`.
4. **Coalesce duplicates.** Repeated `/compact` requests while one is pending refer to the same requested operation rather than creating a backlog. If compaction is already active, do not schedule a second compaction.
5. **Make waiting visible.** Immediately report `Compaction queued.` and report the usual success or no-op result when the request settles. An already-active compaction should have a distinct response from a mid-turn wait.
6. **Preserve cancellation and teardown.** Cancelling the command removes its pending request or aborts its running maintenance as appropriate. Session disposal must not leave a handler waiting indefinitely.
7. **Keep compaction out of model history.** Queueing does not consume a model turn or change the existing command and compaction event contracts.

For example, with turn A running, prompt B already accepted, then `/compact`, then prompt C:

```text
A -> B -> compact -> C
```

If another compaction is already active, the request coalesces with that operation rather than producing a second compaction.

## Why revisit the earlier decision

The original queued-manual-compaction design rejected queuing the command because a second command queue could reorder previously accepted prompts. This proposal preserves that invariant by putting maintenance into the existing admission order instead of creating a second queue.

The current package README still describes queued commands as an open direction.

## Scope

This proposal covers manual `/compact` admission only. It does not change automatic pressure compaction, range selection, summarization, durable lock handling, or the existing FIFO behavior of ordinary prompts during compaction.

Splitting the conflated `busy` diagnostic remains useful independently and is already discussed in [#6223](https://github.com/deepseek-ai/deepseek-harness/discussions/6223).

## Acceptance cases

- A running turn, earlier queued prompt, `/compact`, and later prompt execute in acceptance order.
- Concurrent idle admission cannot bypass a queued compaction.
- Repeated `/compact` requests while pending do not create multiple compactions.
- `/compact` during active compaction does not schedule another compaction.
- Cancelling a queued request prevents execution; cancelling a running request preserves existing cleanup guarantees.
- Disposal settles queued handlers without hanging teardown.
- A request that reaches idle with no compactable history reports `No compactable history yet.`
- Queueing adds no model turn and does not change durable compaction lock behavior.
