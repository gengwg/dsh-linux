# Model failover design

## Intent

Keep a session working when its selected model provider has a transient failure. The existing retry policy retries the same route; this change adds an explicit, ordered fallback route after downstream recovery is exhausted.

## Goals

- Configure fallbacks as a `modelFallbacks` dictionary on `agent-loop`, keyed by source provider, with ordered provider/model targets.
- Run existing request-error recovery first. A normal provider `retryPolicy` also decides which failure codes are eligible for failover.
- Switch only failed attempts with no visible assistant blocks. Never replay partial text, reasoning, or tool calls against another model.
- Record the target through the existing durable `model/selection` event so later steps keep the working route. A launcher that explicitly reapplies its configured default on resume keeps that existing precedence and may fail over again.
- Skip routes already tried in the step, including cycles across providers.
- Patch the pinned upstream source and shipped JavaScript with exact content hashes, and stop installation or upgrade when an anchor drifts.

## Non-goals and anti-goals

- No automatic discovery or load balancing across arbitrary providers.
- No failover for aborts, authentication failures, invalid configuration, or other codes outside the source provider's normal `retryableCodes`.
- No mid-stream continuation, duplicate-output suppression, UI editor, new dependency, or upstream behavior change when `modelFallbacks` is empty.
- Do not hide the switch in an adapter wrapper: request headers and assistant messages must retain the provider/model that actually answered.

## Approaches

1. **External gateway:** works without a runtime patch but hides the real upstream route from DSH session history and requires another service. Not chosen.
2. **Recovery-plugin-only switch:** attractive but the prepared call and assistant attribution remain bound to the original route. Not chosen.
3. **Agent-loop fallback with a fail-loud runtime patch (chosen):** the loop already owns retry attempts, durable model selection, request headers, and partial-attempt state. It is the smallest seam that preserves correct attribution and replay behavior.

## Configuration

```yaml
- id: agent-loop
  config:
    modelFallbacks:
      primary:
        - provider: backup
          model: backup-model
```

The target may specify `reasoningEffort`; omission resolves the target adapter's default. Empty or absent mappings preserve current behavior. Same-provider retries run first when `dsh-llm-retry` is enabled. Disabling that plugin makes an eligible failure fall back immediately.

## Verification

Two local OpenAI-compatible endpoints prove the behavior through real headless DSH runs: primary failure and one same-provider retry, secondary success, and continued secondary use on the next step. Additional cases prove recovery after headless resume reapplies its configured default, no fallback after partial output, no fallback for a non-retryable error, cycle termination, idempotent patching, and fail-loud drift detection. Focused tests run before and after implementation, followed by the complete repository suite.
