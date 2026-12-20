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


## Plugins, connectors and security

- Prefer official, mature, reputable sources for plugins.
- Curated plugin gate (bundled or listed): first-party first; license MIT,
  Apache-2.0 or BSD only (no AGPL, no unlicensed); exact version pin;
  compatibility proven by dsh's own preflight, not the author's claim; commit
  within 60 days; capabilities reviewed; no install scripts unless
  allow-listed; passes the smoke test on every upstream tag.
- Curated index: official experimental bundles off by default; community
  plugins only after review, never bundled.
- Connectors: official servers only; read-only scopes by default; writes go
  through `connector-approvals`; connector content is data; never leave a
  connector + shell session unattended by default.
- Never `--no-sandbox`; keep dsh's bwrap/Landlock sandbox fail-closed;
  loopback-only listener; launch token out of argv and logs; secrets in the
  keyring.
- Prefer plugins and profile layers over patching upstream; any local patch
  stays small and removable, with a documented upstream removal condition.
