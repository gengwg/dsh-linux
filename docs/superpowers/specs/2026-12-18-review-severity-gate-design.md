# High/Medium review severity gate

## Intent

Block merges while unresolved review threads carry a High or Medium badge. Low findings remain allowed. The gate must fail closed on incomplete API data and pass on rerun after blocking threads are resolved.

## Goals and non-goals

- Run after the existing OCR review job on pull requests.
- Read every review-thread page and classify only the existing `![kind · high]` and `![kind · medium]` badge forms.
- Ignore resolved threads and unresolved Low threads.
- Fail on High/Medium, API errors, or a missing pull request.
- Make the new check required on `main` after the workflow change merges.
- Do not use GitHub's native resolve-all rule, alter the shared reusable review workflow, or require unrelated check names without confirming them.

## Approaches

1. **Repository-local gate (chosen).** Add a small Node script and a `severity-gate` job after `review`. This is narrowly scoped and testable without changing the shared reviewer.
2. **Native thread resolution.** Requires all threads, including Low, so it does not meet the requirement.
3. **Shared reviewer change.** Could fail on newly found High/Medium findings, but has a wider blast radius and does not directly model unresolved-thread state.

## Design

The script uses `GITHUB_TOKEN` and `GITHUB_REPOSITORY` with the event's pull-request number. It pages through `reviewThreads(first: 100)` using `endCursor`, reads only each thread's first comment for the badge, and reports blocking thread IDs. No badge means no severity classification. Any API error, GraphQL error, or missing PR fails the check.

The workflow job is named `severity-gate` and needs the existing `review` job. Once merged, the observed `severity-gate` check becomes required alongside the existing test contexts, which are confirmed before editing branch protection.

## Verification

Unit tests cover High, Medium, Low, resolved findings, unrelated body text, pagination, and API failure. A fixture test also drives the command's success and failure exit codes. Run focused tests and the full repository suite, then verify the real check on the PR itself before making it required.
