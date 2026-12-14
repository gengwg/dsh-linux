# Agent instructions

- Changes reach `main` only through pull requests. Never push to `main`.
- Run `npm test` before opening a pull request and report the result.
- In a new checkout or worktree, run `scripts/setup.sh` before `npm test`.
  Without it `vendor/` and `plugins/node_modules` are missing, and the
  resulting failures look like code failures. If a test still fails, run it
  on unmodified `origin/main` before blaming your change.
- You may merge your own pull request once its checks pass and every review
  comment is fixed or answered. Squash merge only (`gh pr merge --squash`);
  the repo refuses other merge methods.
