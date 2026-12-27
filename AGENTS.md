# Agent instructions

- Changes reach `main` only through pull requests. Never push to `main`.
- Run `PATH="$PWD/vendor/$(node -p process.arch)/node/bin:$PATH" npm test` before opening a pull request and report the result. DSH requires Node 24; a host Node 22 fails on the `using` syntax in `plugins/src/recap.js`, and `scripts/setup.sh` fetches the matching vendor Node.
  For a change only to `.gitignore` or documentation, skip the local run, say so in the pull request and rely on CI.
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


## Development

- Prefer upstream: build on dsh's documented surfaces (`dsh web` CLI,
  profile/bundle format, plugin compatibility preflight) and upstream's own
  bundles and tools (standard preset, preset generator, market index
  generator) before writing our own.
- Raise gaps upstream first. Prefer plugins and profile layers over patching
  upstream; keep any local patch small, tested, and removable, with a
  documented upstream condition that retires it.
- When an upstream release ships equivalent behavior, verify it and remove
  our local plugin, patch, installer hooks and docs together rather than
  keeping two implementations.
- Never edit `runtime/node_modules/` or `vendor/` by hand; change sources and
  reinstall/regenerate.
- The shipped model catalog is the source of truth. Never ship or generate an
  explicit OpenRouter `models` list for a catalog-backed route in defaults or
  profile layers; add missing models through `scripts/patch-openrouter-models.mjs`
  and leave per-model edits to `modelOverrides`.
- User state is part of compatibility. When upstream changes profile or
  settings semantics, migrate existing homes once (backup plus marker) and
  test from a seeded old home, not only a fresh `$DSH_HOME`.
