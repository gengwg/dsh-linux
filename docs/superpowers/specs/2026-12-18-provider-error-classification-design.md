# Provider error classification design

## Intent

OpenRouter guardrail failures currently reach `dsh-llm-pi-ai` as HTTP 403 and are all classified as `AUTH`. The chat UI then replaces the upstream message with “API key is invalid,” which sends users toward credential changes instead of the actual content-filter or budget problem.

## Goals

- Classify an HTTP 403 whose message says `Request blocked by content filter` as `INVALID_REQUEST`. The existing chat UI displays the original message for this code, and the default retry and model-failover policies do not retry it.
- Gate quota wording, including OpenRouter’s `budget limit exceeded` wording, to 403 and other non-authentication statuses so a budget-guardrail 403 becomes `QUOTA`.
- Preserve `AUTH` for every 401 response and unrecognized 403 responses, including a 401 whose text mentions a budget limit.
- Patch the pinned upstream TypeScript source and shipped JavaScript with exact before/after anchors. Installation and upgrade must fail without partial writes when those anchors drift; unrelated upstream changes may proceed.
- Verify the behavior through the real headless DSH JSON event stream, including one request only for each non-retryable rejection.

## Non-goals and anti-goals

- Do not rewrite, redact, or drop session history or tool-call arguments.
- Do not bypass OpenRouter guardrails or change credentials.
- Do not add a new failure code, UI translation, provider, or runtime dependency.
- Do not cache a guardrail failure across user turns. An explicit new turn is allowed because the user may have changed the guardrail; automatic same-step retries stop.
- Do not add a separate compaction state machine. Pressure compaction retains its existing one-attempt behavior; the terminal provider rejection is non-retryable.

## Approaches

1. **Change only UI text:** trivial, but retries and all non-chat consumers would still see the wrong failure code. Rejected.
2. **Wrap provider recovery in a local plugin:** avoids editing upstream, but recovery ordering and durable failure attribution become indirect. Rejected.
3. **Fail-loud patch of `classifyPiAiError` (chosen):** one existing function owns this mapping. Both source and shipped JavaScript receive the same small ordering/content check, following the repository’s established runtime-patch pattern. Review feedback replaced whole-file hashes with the anchors so routine upstream changes outside the classifier do not block upgrades.

## Verification

Unit-level patch tests execute the patched classifier with the recorded content-filter message, an OpenRouter budget response, ordinary authentication failures, and a message-prefixed 403 with no separate status argument. They also prove idempotency, partial-application recovery, installer/upgrade wiring, unrelated-drift tolerance, and no partial writes when an anchor drifts. Headless DSH tests use a local OpenAI-compatible endpoint and inspect the final event’s failure code and request count. The focused tests run before and after implementation, followed by `npm test` and a fresh review of the final diff.
