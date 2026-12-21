# omdsh-dev plugin survey

Checked 2026-12-20 against the repo at [`c041b43`](https://github.com/gengwg/dsh-linux/commit/c041b436cccec4b7cfbe03efc3f5484cedc9fb0d), which pins `@deepseek-ai/dsh@0.3.0-rc.4` in [runtime/package.json](../../runtime/package.json) and ships Node 24.23.0 in [packaging/sources.json](../../packaging/sources.json). The only compatibility check run here is dsh's own preflight in [pipeline/test/compat.test.mjs](../../pipeline/test/compat.test.mjs), executed against that installed runtime. This is a survey and admission shortlist, not a full security audit. While the survey was in progress, main added dsh-advisor to the curated index (#168) and the `allowBuilds` rule for reviewed Git build scripts; this note reflects that state.

## Short answer

No omdsh-dev plugin should be bundled into dsh-linux. [AGENTS.md](../../AGENTS.md) says community plugins are listed only after review and never bundled, and a plugin installed from Discover starts switched off. The right route is a small set of exact-version entries in [packaging/curated.json](../../packaging/curated.json), with no bundle change and no default-on behavior. Main now lists one omdsh-dev plugin, Advisor (`dsh-advisor@0.8.2`, added in #168); the other listed plugins are official or from other community projects.

Recommended additions to the curated index, in this order:

1. `@changfenhuang/dsh-annotation@1.4.11` - small, client-only selection annotation.
2. `@shellraining/dsh-mermaid@0.6.1` - Mermaid fences in the Web client.
3. `@changfenhuang/dsh-genui@0.19.0` - interactive `dsh-ui` replies; highest value, also the largest first-batch review.

Second wave, only if the feature is wanted after a focused review:

- `@shellraining/dsh-inline-code-copy@0.1.8` - clicks copied from inline code; tiny, no settings.
- The Better DSH suite (`dsh-better-dsh@0.12.4`) and individual packages - useful, but they replace native goal, compaction and question-card rows, so they need their own compatibility and preset review.
- `dsh-better-sidebar@0.35.1` - popular and active, but its host/client surface is far too broad to call reviewed yet.

The main exclusions are below; repositories not named there were not selected. In particular, `dsh-mnemon` duplicates the bundled Engram memory, `dsh-llm-fallbacks` duplicates the existing model failover, and `dsh-ego-browser` is GPL-3.0-only.

## What omdsh-dev is

[Oh My DSH](https://github.com/omdsh-dev/.github/blob/main/profile/README.md) is an independent, unofficial community. Its own profile says it has no affiliation, authorization, partnership, sponsorship or endorsement from DeepSeek, and that being listed is not certification of safety, compatibility or maintenance. Repositories are autonomous and rights stay with their authors; quality therefore varies repo by repo.

The org is bigger than its flagship projects. GitHub repository search reports 137 repositories, and a search for repositories pushed since 2026-10-21 returned 61. Of the 56 with a package manifest and a default-branch commit in that window, 55 are MIT, Apache-2.0 or BSD-3-Clause (two only in `LICENSE`, not in `package.json`); one is GPL-3.0-only. The rest are older, docs, placeholders or apps outside the plugin model.

Two source-identity traps matter for curation:

- Some repositories are mirrors or syncs rather than the upstream owner. `dsh-browser`'s installer fetches from `Lum1104/dsh-browser`; `dsh-mermaid` is a fork of `MrmoLabs/dsh-mermaid`; several `lhh010` plugins have recent docs/sync commits in December. Pin and review the repository that actually owns the code.
- Some community packages use `@deepseek-ai/...` names (`@deepseek-ai/dsh-shuttle`, `@deepseek-ai/dsh-fusion`, `@deepseek-ai/dsh-tool-scout`, `@deepseek-ai/dsh-essential`) or package names owned by someone else on npm. Never treat those as official and never let an npm install resolve to a different publisher. This is the same failure mode already called out for `dsh-agent-router` in the README.

## Gate results

All rows below were run through `pipeline/test/compat.test.mjs` against dsh 0.3.0-rc.4; npm packages were tested by exact name and version, Git-only packages by a full commit.

| Candidate | Preflight | Notes |
|---|---|---|
| `@changfenhuang/dsh-annotation@1.4.11` | PASS | No `dependencies`; one peer dependency (`cordis`); client only. |
| `@shellraining/dsh-mermaid@0.6.1` | PASS | Depends on `mermaid@11.17.2`; no test suite. |
| `@changfenhuang/dsh-genui@0.19.0` | PASS | Install and `--dump-config` also passed in a throwaway profile. |
| `dsh-advisor@0.8.2` | PASS | No runtime dependencies; already listed in the curated index (#168) at its tag commit with an allow-listed `prepare` build. |
| `@shellraining/dsh-inline-code-copy@0.1.8` | PASS | No runtime dependencies; no test suite. |
| `dsh-better-dsh@0.12.4` and all five Better DSH packages | PASS | Requires Node `^24.22.3 || >=26.13.1`; bundled Node 24.23.0 satisfies it. |
| `DSH-better-sidebar@0.35.1` | PASS | 23.7 MB, 880 npm files. |
| `dsh-mnemon@0.5.72` | PASS | Large provider dependency tree; overlaps Engram. |
| `dsh-llm-fallbacks@0.9.2` | PASS | `package.json` has no license field; `LICENSE` is MIT. |
| `@oh-my-dsh/mini-ptc@0.6.0`, `@oh-my-dsh/auto-team@0.2.8`, `@shellraining/dsh-fluent-theme@0.1.16` | PASS | Niche or not selected; see below. |
| `@huiliyi37/dsh-office@0.2.8` | REFUSED | `engines.dsh` is `>=0.2.0-rc.1 <0.3.0-0`. |
| `@dsh-external/dsh-sidechain@0.3.0-rc.3` | REFUSED | `engines.dsh` allows only rc.1, rc.2 and rc.3. |
| `@dsh-external/workflow@0.1.6` | REFUSED | Peer dependencies are pinned to `^0.2.2-rc.5`. |
| `@dsh-external/dsh-input-history`, `@dsh-community/dsh-paste-input`, `@dsh-external/dsh-file-trace`, `dsh-notification` (Git pins) | PASS | Not on npm under those names; Git source only. |
| `dsh-lazy-session-list@0.2.0` (Git pin) | INSTALL ERROR | Not on npm; pnpm refuses the Git dependency's `prepare` build script (`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`). |
| `@dsh-external/dsh-ui-progress@0.11.25` (Git pin) | INSTALL ERROR | pnpm 404 on `@deepseek-ai/dsh-type-meta`; not installable today. |

## Recommended first batch

These pass the written gate on the checked date: acceptable license, exact version available, preflight passes, recent commit, no install scripts. They still need the normal capability review and a smoke test on the real app profile before an admission entry is written.

### `@changfenhuang/dsh-annotation@1.4.11`

- License MIT; last commit 2026-11-03, which is 47 days old today and would breach the 60-day rule around 2027-01-02 if nothing newer lands.
- Preflight passes. The npm tarball is 188 KB, 11 files, and declares no `dependencies` or install scripts. Its only package dependency field is a `cordis` peer dependency.
- The host half is effectively empty; selection, annotation chips, pending-annotation persistence and reply rendering are client code. Pending annotations use `localStorage`; the source scan found no network calls.
- No `engines.dsh` range is declared, so preflight is the only compatibility evidence unless a UI smoke is added. Test on the current Web client before listing.

### `@shellraining/dsh-mermaid@0.6.1`

- License MIT; last commit 2026-12-18; preflight passes. The npm tarball is 6.6 MB and depends on `mermaid@11.17.2`.
- Registers `mermaid`, `mermaidjs` and `mmd` fences on the official chat markdown fence slot, renders diagrams in a card, and adds code/diagram switching and source copy.
- The README says strict rendering disables HTML labels and sanitizes adopted SVG, but explicitly says this is not a network sandbox for the Mermaid runtime.
- No test suite. Type-check, build and package checks are upstream's only automated evidence, so a real Web smoke is required.
- This fills a visible gap: the pinned upstream runtime has no Mermaid client renderer.

### `@changfenhuang/dsh-genui@0.19.0`

- License MIT; published and committed 2026-12-20; preflight passes; install plus `dsh --dump-config` passed in a throwaway profile.
- Adds a `render_ui` model tool, the `dsh-ui` fence and a `genui` skill. Freeform `visual` HTML renders in an iframe with `sandbox="allow-scripts"`; other components use a validated component vocabulary.
- Defaults keep usage reporting off: `usageStats` and `usageReporting` are both false. Local counters are opt-in (`usage.sqlite` under the profile's `.dsh/genui` directory); remote reporting needs both opt-ins and posts only daily counts, a random installation id, OS family and version to `cczh-usage.taekchef.workers.dev`. That endpoint must be disclosed in the curated description.
- It is large (15.2 MB, 376 npm files) and changes the model's prompt/tool surface. Check interaction with the dsh-linux generated presets and with the model-favorite composer UI before listing.
- No pre/postinstall scripts; `prepack` only runs in the publisher's build.

## Second wave and watch list

- **`dsh-advisor@0.8.2`** is already listed in the curated index (#168); it is not a new recommendation. Main's reviewed entry pins its tag commit, allow-lists its `prepare` build and records the same model-gate and token-cost caveats. There is no config-level `enabled` key; the plugin-row switch is the master switch and `defaultEnabled` is true. Both provider and model must be configured explicitly, and missing either is a hard gate, so installing it starts no model calls until the pair is set. Its next-prompt prediction overlaps our opt-in prompt suggestion (`promptSuggestion`) only in the prediction part; the review advice is new.
- **`@shellraining/dsh-inline-code-copy@0.1.8`** (MIT, last commit 2026-12-16, preflight pass). Very small, no dependencies, no settings, no storage. Low value compared with the first batch; easy to list later if the index should cover small UI conveniences.
- **Better DSH `0.12.4`** (Apache-2.0; five packages pass preflight; bundled Node satisfies the Node floor). The umbrella bundle disables native `goal`, `goal-round-driver`, `command-goal`, `tool-goal`, `ui-goal`, `compaction-basic` and `ui-user-questions`, then supplies its own goal, compaction, question card, PTC exemption and Codex/Claude CLI subagents. `dsh-better-compact` also pulls `@napi-rs/canvas`. This is real functionality, not a drop-in tweak: review the row replacements against dsh-linux's generated presets and compaction settings, and smoke the Timeline/goal interaction before listing. Individual packages are easier candidates than the umbrella: `dsh-better-ask-user` and `dsh-better-ptc` are the smallest.
- **`DSH-better-sidebar@0.35.1`** (MIT, last commit 2026-12-20, preflight pass). 23.7 MB, 880 files. It adds file editing/saving, Git discard and graph actions, WebSocket routes, external-app opening, a Clues hub that can fetch Feishu/GitHub resources and install runtime dependencies, and optional side-chat installation. It is high-popularity and active, but calling it reviewed on this pass would be dishonest. A dedicated capability and permission review is a prerequisite.

## Excluded now

| Plugin | Why not now |
|---|---|
| `dsh-mnemon@0.5.72` | MIT and active, but a second memory system on top of bundled Engram; 18 provider/source/strategy packages, including providers for external memory services, and a `.mnemon` data tree. Confusing overlap and large dependency surface. |
| `dsh-llm-fallbacks@0.9.2` | MIT in `LICENSE` only, active, preflight pass. Adds selectable fallback chains. dsh-linux already ships opt-in provider failover (`agent-loop.modelFallbacks`, [design](../superpowers/specs/2026-12-17-model-failover-design.md)) and retry policy; two fallback systems would be worse. |
| `dsh-browser` | Not a single installable plugin. Root package is `private: true`; README requires `curl ... | bash` installer and a separate Chrome/Edge/Firefox extension. Installer and README point at `Lum1104/dsh-browser`. Revisit only if it becomes an npm/Git bundle with a documented extension install. |
| `dsh-ego-browser` | GPL-3.0-only, which the gate excludes. |
| `dsh-office@0.2.8` | Preflight refused; version only declares DSH `<0.3.0-0`. |
| `dsh-sidechain@0.3.0-rc.3` | Preflight refused; exact engine range ends at rc.3. |
| `dsh_workflow@0.1.6` | Preflight refused; peer dependencies pinned to 0.2.2-rc.5. |
| `dsh-shuttle`, `dsh-fusion` | Peer dependencies pinned to 0.2.3-alpha.2, plus `@deepseek-ai` package names that are not official. Our own agent-session-import already covers the import side. |
| `dsh-lazy-session-list@0.2.0` | Not published on npm; Git install needs an exact `allowBuilds` key for its `prepare` build script under the rule added in #168. Not reviewed or selected; a useful performance idea for later. |
| `dsh-notification@0.1.4` | Last commit 2026-09-01, outside the 60-day rule; the unscoped npm package `dsh-notification@0.2.0` belongs to `nishit130/dsh-notification`, so an npm entry would install a different project. Desktop completion notification is the clearest real gap in the shortlist, but this repo cannot be listed as is. |
| `dsh-lsp` | Last commit 2026-08-15, outside the 60-day rule; its TypeScript server is fetched with `npx -y` at first use, which is an unreviewed code download. |
| `dsh-ui-progress@0.11.25` | Git install fails on a missing `@deepseek-ai/dsh-type-meta` package. |
| `dsh-input-history`, `dsh-paste-input`, `dsh-file-trace` | Git-only packages that pass the Git preflight, but their recent commits are docs syncs and the packages are not on npm. Lower priority; keep out of the first batch. |
| `dsh-web-skin`, `dsh-gonic`, `dsh-memos`, `dsh-pi-models` | Declare DSH `<0.3.0` ranges in `package.json`; not compatible with the pinned rc.4. |
| `dsh-app-center` | Bundle platform list includes only `darwin`. |
| `dsh-rust-optimize`, `dsh-browser4` | Declare install/postinstall scripts; not allow-listed. Also very new. |
| `dsh-supermesh`, `dsh-serenity-plugin`, `dsh-bot`, `dsh-minigames`, `7d7d` | Niche, alpha, chat/game apps or unassessed; not plugin gaps worth curating now. |
| `dsh-auto-team`, `mini-ptc`, `dsh-fluent-theme` | Preflight passed, but no clear gap for dsh-linux right now. |
| `dsh-accessibility`, `session-teleport` | Active and license-compatible, but niche and not tested in this pass; no clear gap for dsh-linux. |
| `dsh-trace-waterfall` | Last sync targets DSH 0.2.2-rc.5; not selected. |
| `dsh-plugin-check`, `dsh-security-audit`, `dsh-session-health`, `dsh-toolkit`, `dsh-whale-report` | Old baselines outside the 60-day rule; not selected. |

## Builtin or default off

- **Builtin: no.** [AGENTS.md](../../AGENTS.md) prefers official sources and says community plugins are listed only after review and never bundled. Copying an omdsh-dev plugin into `bundle/` would also turn an upstream project into a maintenance fork.
- **Default off: yes, and it is already enforced.** A plugin installed from Discover starts switched off. If a first-batch entry is later added, it stays opt-in exactly like DSH IM, Cost Meter and Kubectl Guard.
- If a gap is worth owning rather than listing, raise it upstream first. The only candidate here wide enough to justify a first-party default-off plugin is desktop completion notification; the omdsh-dev implementation is stale and its npm name is taken. Even then, prefer an upstream request or a small local plugin, not vendor code.
- Mermaid rendering and text annotation look like features upstream could own; until then, listing the MIT plugins is the smaller change.

## Before writing curated entries

1. Verify the npm tarball matches the reviewed source at the exact version (for Git entries, pin the reviewed full commit).
2. Record the capability review facts in `why`: network endpoints (GenUI usage reporting opt-in), storage (annotation `localStorage`, GenUI `usage.sqlite`), no install scripts.
3. Run a real app-profile smoke on the pinned runtime, including the dsh-linux generated presets and Electron/Web UI; preflight alone does not prove client rendering.
4. If a reviewed Git entry needs its build script, add an exact `allowBuilds` key for that package and commit; the pipeline pre-approves only that key and Discover still asks the user on install.
5. Add entries only through the existing index pipeline and keep them out of `bundle/`.

## Limits

- No full source audit of the large candidates; findings are from production manifests, READMEs, selected source reads, npm metadata, and preflight runs.
- No browser or Electron interaction, real model call, account credential or production profile was used. `--dump-config` is not a UI smoke.
- No npm tarball-to-Git byte comparison was done for any candidate.
- All status, version and commit dates are as of 2026-12-20; recheck before admission, especially the annotation repo's 60-day window.
