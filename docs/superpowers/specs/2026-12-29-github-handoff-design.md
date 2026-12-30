# GitHub handoff design

## Intent

Let a DSH Linux session finish the two steps it currently prints for the user:
push an existing local branch and open its GitHub pull request. Remove the
copy/paste, not the credential boundary or the user's review of the action.

## Goals

- Run fixed `git push` and `gh pr create` operations from the trusted Host.
- Reuse the Host's existing SSH agent and `gh` login; never copy credentials.
- Require a one-shot approval with repository, branch, commit and payload hash.
- Verify that the approved local commit is what gets pushed and check the same
  remote commit before and after pull-request creation.
- Fail closed on invalid input, changed repository state, missing approval and
  nonzero `git`/`gh` exits.

## Non-goals and anti-goals

- No arbitrary host shell, force-push, branch deletion, remote selection,
  credential arguments, PR merging or other GitHub writes.
- No second GitHub token or write-enabled general MCP connector.
- No live push or PR during development and verification.
- No change to sandbox modes, credential scrubbing or existing read-only GitHub
  connector behavior.

## Approaches

1. **Current state:** print commands for the user. Safe, but does not solve the
   workflow problem.
2. **Write MCP connector only:** can create branches, file commits and PRs, but
   cannot push the existing local commit and adds token-scope setup.
3. **Dedicated Host handoff (selected):** two narrow tools use fixed argv and
   the existing Host logins. This covers the actual workflow with the smallest
   new authority: one non-force push and one PR creation, each approved.

## Design

Add `dsh-linux-plugins/github-handoff`, mounted by the default bundle.

- `github_push({ cwd, repository, branch, commit, destination })` accepts an
  absolute worktree root, `owner/repo`, a non-default local branch, a full SHA,
  and the exact effective push URL from `git remote get-url --push --all origin`.
  It verifies the canonical worktree, current branch, HEAD, that URL as exactly
  one credential-free GitHub SSH push URL for the repository, and the live
  default branch. Fixed SSH, hook and credential
  configuration prevents repository-controlled helpers from running. A temporary
  Git directory shares only the object store and excludes repository/global/
  system configuration, so a post-approval config race cannot redirect the push.
  The push uses `<approved-SHA>:refs/heads/<branch>` without force, reads the
  remote ref back, then sets upstream explicitly.
- `github_create_pull_request({ repository, base, head, commit, title, body })`
  verifies through `gh api` that the remote head still equals `commit`, then
  runs `gh pr create` with inline title/body and an explicit host/repository.
  The created PR's head is read back; a later mismatch is reported with its URL
  and is never closed or retried automatically. This is a point-in-time check,
  not a guarantee that the branch cannot advance afterward.
- Both tools return the exit code and bounded output. Validation and stale-state
  checks fail before the mutating command. A nonzero exit or failed readback
  reports an unknown outcome rather than suggesting a blind retry.
- The `tools/pre-execute` hook always asks. Its reason includes a SHA-256 of the
  complete request, the validated push destination and the full title/body.
  Control characters and Unicode format characters are escaped for display while
  the digest stays over the raw values. Bodies over 6000 characters are refused
  rather than hiding content from review. Both tools are excluded from remembered
  session approvals and the remember checkbox. Full access, delegated agents,
  and calls whose agent session or approval policy is unavailable get an
  explanatory refusal.
- `settings.json` may set `github.sshAuthSock` for a nonstandard agent socket;
  otherwise the Host environment is inherited. The custom path must be an
  existing socket owned by the current user. Child processes use an explicit
  environment allowlist, so inherited Git routing/config and token variables
  cannot redirect the operation. No tool argument can set the environment or
  executable.

## Trust boundaries and abuse cases

Model output and repository state are untrusted. GitHub credentials and Host
environment are trusted assets. Tests therefore cover option/refspec injection,
default-branch pushes, wrong or credential-bearing origins, stale HEAD, remote
races, hook/SSH-command suppression, URL rewriting, prompt suppression,
payload-changing approvals and unapproved execution. Local git hooks and
repository SSH/helper overrides are disabled because a push must not run
repository-controlled code with Host credentials.

## Verification

Unit tests use fake `git`/`gh` executables and real temporary repositories where
useful. A real headless DSH run proves that the tools are offered and an
unapproved write never reaches either executable. Focused tests are followed by
the repository's complete `npm test` and an independent diff review.
