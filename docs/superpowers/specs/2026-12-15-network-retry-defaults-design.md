# Hosted-provider network retry defaults

## Intent

Keep agent turns alive through network switches and extended outages instead of ending them after DSH's default five model-request retries. Apply the same default in DSH for Linux and to the developer's current profile without weakening existing recovery.

## Goals

- Preserve DSH's provider retry policies, including the default five retries for `EMPTY_RESPONSE`, `INVALID_TOOL_ARGUMENTS`, `RATE_LIMIT`, `SERVER`, `TIMEOUT`, and `TRANSPORT`.
- After the downstream policy declines another attempt, extend only `TIMEOUT` and `TRANSPORT` failures inside the existing turn and step.
- Allow at most 720 additional attempts and at most six hours between the first and last scheduled extension, plus the final in-flight attempt and backoff.
- Leave provider catalogs, endpoints, credentials, model selections, and custom retry exclusions unchanged.
- Exclude local Ollama from the hosted network extension.

## Non-goals

- Reopen turns already marked Failed.
- Add rate-limit, server, empty-response, or tool-argument failures to the extension budget.
- Retry authentication, quota, invalid-request, or other permanent failures.
- Add a connectivity probe or automatic `go` messages.
- Change Ollama's existing retry behavior.

## Constraints

- DSH's mounted `dsh-llm-retry` executor runs first. The extension delegates to it and acts only when it returns no retry.
- A route with `maxRetries: 0`, `mode: always`, or a `retryableCodes` list that excludes the failure keeps that decision; the extension does not override it.
- Every retry can be another billed provider request, including a request accepted before a mid-stream transport failure. The extension permits up to 720 additional requests, bounded independently by the six-hour wall clock.
- Retry scheduling and starts reuse DSH's existing durable `llm/retry` and `llm/retry-started` events; projection state reconstructs the extension count and start time from the session log.
- User patch layers can disable the extension row or override its config.
- The current-profile bundle lives outside the worktree and is removed after upgrading to a DSH for Linux build that includes the extension.
- Do not commit, push, or open a PR without a separate user request.

## Approaches

1. Set a larger provider `maxRetries` and explicit `retryableCodes`. Rejected: one normal policy shares its budget across every listed code, and an explicit list replaces DSH's defaults. This either removes existing 429/5xx recovery or gives those failures the long budget too.
2. Add a downstream `agent/request-error` listener that extends only network failures after DSH's policy finishes. Selected: it preserves existing behavior and gives network failures their own attempt and wall-clock budgets.
3. Watch failed turns and inject `go`. Rejected: this duplicates user input and risks repeating side effects instead of preserving the open step.

## Implementation

- Add `dsh-linux-plugins/network-retry` with configurable attempt, elapsed-time, backoff, and excluded-provider settings.
- Run the upstream retry executor first. If it returns no retry, check cancellation, network code, provider policy, exclusion, attempt count, and elapsed time before scheduling one extension.
- Reuse durable retry events with a distinct policy key. A host-only session projection resets at step/turn boundaries and derives retry count and first-extension time from committed events.
- Insert the listener in the default DSH for Linux bundle.
- Install a standalone copy of the same listener from a stable directory outside the worktree for the current older app; remove that bundle after upgrading.

## Verification

- Test the real upstream executor and extension together: existing rate-limit retries stay bounded, network failures continue into the extension, permanent and excluded failures stay terminal, and cancellation stops waiting.
- Watch the new tests fail before implementation and pass afterward.
- Prove route generation and the composed profile retain their previous provider retry configuration and Ollama remains excluded.
- Install the corrected current-profile bundle from its stable path, inspect its mounted row, and confirm the default model selection is unchanged.
- Run focused suites and full `npm test`; review the final diff. Icon and metadata resources are validated, but rendered display remains unverified without browser control.
