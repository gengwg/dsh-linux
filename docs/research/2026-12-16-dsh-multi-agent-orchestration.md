# DSH multi-agent orchestration and agent swarms

Checked 2026-12-16 against the **running installation**, not merely the checkout. Host Runtime `getVersion` through `cordis_inspect` returned **0.3.0-rc.3**, matching `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh/package.json` lines 1–11 and the runtime pin at `/opt/dsh-linux/resources/runtime/package.json` lines 1–11. Installed-file citations below refer to that exact runtime. Web/GitHub checks were performed on 2026-12-16 (some responses carried timestamps just after midnight UTC on 2026-12-17).

**Verified means directly observed in the installed runtime or a cited first-party repository/document. Inference and recommendation are labeled separately.** No plugin was installed, enabled, or changed. No third-party plugin test suite was run, and no popularity ranking is made.

## Answer

**Yes. DSH has substantial built-in multi-agent orchestration: fresh and context-inheriting subagents, inter-agent messaging and lifecycle control, an optional shared Agent Teams task DAG, and a JavaScript workflow engine for large fan-out.** The official product vocabulary is **Subagents**, **Agent Teams**, **Workflow**, and experimental **Ralph**, not “agent swarm.” A swarm is better understood as a community pattern implemented over these primitives, not a separate official runtime or product.

Official optional packages add one-shot Claude Code and Codex delegation and an experimental Ralph loop. The installed source also documents an experimental OAR adapter, but its packages are not installed in this runtime and it is not in the official optional/on-demand catalog. Do not describe OAR as an available official bundle here.

For most DSH users, start with the native features. Use a third-party DSH plugin only for a specific missing control plane or policy, after checking its exact DSH compatibility. Use an external framework when the application itself needs durable distributed execution, language-specific SDKs, or a provider-independent service outside DSH’s single-process, interactive harness model.

## 1. What the running DSH includes

### Subagents: verified

The base bundle mounts the subagent service, in-process `spawn` and `fork` providers, delegation tools, control tools, Agent Teams, and the PTC workflow engine (`/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml` lines 384–436). The generated package inventory independently lists those packages and external backends (`/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/packages.md` lines 541–566, 609–614).

| Primitive | Concrete behavior and limits | Evidence |
|---|---|---|
| **Fresh spawn** | A fresh in-process child with an empty conversation. It inherits cwd, lineage, model/reasoning/output-token defaults and the selected preset, but no parent transcript. It can independently select a preset. | `dsh-subagent-spawn-in-process/README.md` lines 10–12, 30–32, 52–56, 82–84 under `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/` |
| **Fork** | Seeds the child once with the parent’s completed turns, excluding the current in-flight turn. Later parent turns do not propagate. It does not support an independent preset. | `dsh-subagent-fork-in-process/README.md` lines 10–12, 30–36, 70–86 under the same installed package root |
| **Managed activation** | A common service handles provider admission, cancellation, ownership, discovery, structured results, and cleanup. Local children have durable Sessions and can accept follow-ups/cold-resume; external executions are one-shot. | `dsh-subagent/README.md` lines 10–12, 45, 61–65, 89–95 |
| **Messaging/control** | `send_message` addresses another continuable member in the same tree; acceptance is not a reply. `list_agents` lists the tree and capacity. `wait_agent` waits only for the exact caller’s inbox. The base bundle disables the model-facing `interrupt_agent` by default. | `dsh-tool-subagent-control/README.md` lines 43–62, 194–205; `dsh-base/cordis.patch.yml` lines 405–410 |
| **Concurrency/depth** | Default `maxActiveSubagents` is **8 per subagent tree**, including starting, resident, stopping, and external children; the root consumes no slot. Admission at capacity rejects rather than queues. Default model-tool `maxDepth` is **1**, so direct children only. These are separate limits. | `dsh-subagent/README.md` lines 47–59; `dsh-tool-subagent/README.md` lines 45–55, 62–64 |
| **External ACP/DSH SDK** | ACP runs a fresh out-of-process agent with its own runtime/model/tools and only the selected cwd shared. It is one-shot and cannot accept `agentPreset`, `agentOptions`, structured output, or a harness depth cap. The package index also describes a DSH SDK subprocess backend, but that package did not resolve from this installation. | `dsh-subagent-acp/README.md` lines 10–12, 28–48, 151–162; `dsh-agent-preset/skills/dsh-doc/references/packages.md` lines 545–553 |

The ordinary model-facing `subagent` tool returns a child name immediately, not the final result. Completion arrives by notice. Only spawn supports independent presets; fork and external providers reject them. Explicit child model routes require supported backends and Host authorization. (`dsh-tool-subagent/README.md` lines 58–81.)

**Limitations:** capacity slots and residency are process-local; they do not coordinate two DSH processes or cap cumulative Session history/token usage. External children have no local Session and no follow-up input. Discovery is a snapshot, not a delivery guarantee. (`dsh-subagent/README.md` lines 255–270; `dsh-tool-subagent-control/README.md` lines 199–205.)

### Agent Teams: verified, optional per Session

Agent Teams adds a durable shared task board to an existing subagent tree. It does not create the agents or a second messaging system. Four tools (`team_task_create`, `team_task_get`, `team_task_list`, `team_task_update`) support tasks, dependencies, compare-and-set ownership, and advisory write scopes. A pending task becomes claimable only after every dependency completes. (`dsh-agent-team/README.md` lines 10–12, 61–83; `dsh-tool-agent-team/README.md` lines 49–59.)

The base-backed profiles ship it, but **new Sessions default to Team mode off**. Enable **Use Agent Teams** in the root Session’s model/reasoning menu; there is no separate Plugins-page switch. (`dsh-agent-team/README.md` lines 25–32; `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh/docs/upgrade-guide/v0.2.1-rc.2/session-team-mode/guide.md` lines 10–20.)

This is an **autonomous collaboration board**, not a deterministic DAG executor. Task readiness never starts an owner; the model/members must claim or receive work, and task changes do not wake `wait_agent`. All members share one checkout. Write scopes only warn about overlap: they are not file locks or sandbox confinement. (`dsh-tool-agent-team/README.md` lines 121–132, 157–165.)

Other limits: one process, no automatic worktree/remote member/merge, no automatic task-owner release after inactivity or failure, and whole-board browser broadcasts. (`dsh-agent-team/README.md` lines 187–202.)

### Workflow: verified deterministic fan-out

The `workflow` tool runs a model-authored **plain JavaScript orchestration script** over `ctx.workflowEngine`. It supplies `agent()`, `parallel()`, `pipeline()`, `phase()`, and `log()` hooks and returns JSON. It is intended for explicit workflow/large-orchestration requests, not one or two ordinary delegations. Foreground execution waits for all work; background execution creates a managed job. (`dsh-tool-workflow/README.md` lines 10–12, 25–50.)

The PTC engine runs the script in a fresh Node process under the calling Session’s file policy. Defaults are:

- `maxConcurrentAgents: 0` (derived from available CPU parallelism);
- `maxTotalAgents: 1000` per run;
- `maxItemsPerCall: 4096`;
- `syncTimeoutMs: 5000` for the initial synchronous VM slice.

There is **no overall workflow elapsed deadline**. Cancellation stops the managed process and disposes children. Workflow caps are cooperative, not security quotas or token budgets. (`dsh-workflow-ptc/README.md` lines 10–12, 39–61, 147–158.)

Each `agent()` starts a managed activation and awaits its text/structured result. Ordinary child failure becomes `null`; malformed hooks/options/cap failures fail loudly instead of pretending success. (`dsh-workflow-ptc/README.md` lines 51–55; `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh/docs/subsystems/workflow.md` lines 98–125.)

**Distinction:** Workflow is deterministic fan-out/fan-in once the script is written, although the model writes that script and each child remains autonomous within its task. Agent Teams is model-led collaborative work sharing. Ralph is sequential fresh-agent iteration toward one objective. They are not interchangeable “swarm modes.”

### Ralph: verified experimental optional bundle

`@deepseek-ai/dsh-experimental-ralph-bundle` is listed as a shipped optional bundle, and its package is installed at version 0.3.0-rc.3. It is marked Experimental and disabled in shipped defaults. (`/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh-official-bundles/src/bundles.ts` lines 59–87; `.../src/plugin-manager.ts` lines 74–95; `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh-experimental-ralph-bundle/package.json` lines 1–48.)

Ralph runs one fresh child per foreground round toward an immutable objective. Only a bounded structured handoff and the shared workspace cross rounds; no parent conversation or previous child Session is copied. Default/ceiling is 256 rounds. (`dsh-tool-ralph/README.md` lines 10–12, 25–47.)

It is **not parallel fan-out**, has no background/resume checkpoint, no independent completion evaluator, no within-round fan-out, and only round count bounds aggregate effort. Completion and blockers are worker self-reports, not verification. Use it only when the human explicitly requests Ralph-style iteration; use same-session goals for ordinary long-running work. (`dsh-tool-ralph/README.md` lines 154–167.)

### Official Claude Code and Codex providers: verified on-demand, not installed

`ON_DEMAND_BUNDLES` contains exactly `@deepseek-ai/dsh-subagent-claude-code` and `@deepseek-ai/dsh-subagent-codex`. Their offline Official catalog entries describe one task using native authentication/settings. (`/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh-official-bundles/src/bundles.ts` lines 89–93; `.../src/catalog.generated.ts` lines 5–23.) Neither package resolved from the running installation, so they are **official install-on-request options, not currently installed providers**.

Their installed-version package inventory describes Claude Code over its official Agent SDK and Codex over its official app-server protocol (`dsh-agent-preset/skills/dsh-doc/references/packages.md` lines 545–553). The current upstream READMEs specify fresh, unattended, one-shot execution, native authentication/settings, no continuation, and no harness-side human approval path: [Claude Code provider](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/subagent-claude-code/README.md), [Codex provider](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/subagent/subagent-codex/README.md). These README links are upstream supplementary evidence; the authoritative fact for this machine is that the official on-demand entries exist but packages are absent.

### Experimental OAR: source-documented, not an available bundle here

The generated installed docs include `@deepseek-ai/dsh-experimental-subagent-oar` and `@deepseek-ai/dsh-experimental-tool-subagent-oar` (`dsh-agent-preset/skills/dsh-doc/references/packages.md` lines 270–271; `/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh/docs/config-catalog.md` lines 2083–2129). The current upstream [OAR README](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/subagent-oar/README.md) says it embeds OAR to delegate one-shot text tasks to native Codex/Claude Code, with other runtimes unverified and no DSH approval UI.

However, neither OAR package resolved from this installation, and **OAR is absent from `OPTIONAL_BUNDLES`, `ON_DEMAND_BUNDLES`, and the Experimental bundle badge list** (`dsh-official-bundles/src/bundles.ts` lines 59–93; `.../src/plugin-manager.ts` lines 74–95). Therefore OAR is a source-level experimental integration, **not a verified user-facing official optional bundle in DSH 0.3.0-rc.3**. This distinction avoids extrapolating a generated package-reference index into an installable catalog.

### “Swarm”: inference from verified product vocabulary

The installed subsystem/package docs use Subagents, Agent Teams, Workflow, and Ralph. No official “swarm” orchestration primitive or bundle appears in the authoritative catalogs cited above. Thus **“swarm” is a useful community umbrella for fan-out/team topologies, not an official DSH product term established by this installation**. The similarly named OpenAI Swarm is a separate, superseded educational framework, not a DSH integration.

## 2. Third-party DSH plugins and indexes: verified sample, not an invented ecosystem

A real ecosystem exists. DSH’s own guide says it ships **no index source**; users add third-party format-1 indexes, whose claims DSH does not verify (`/opt/dsh-linux/resources/runtime/node_modules/@deepseek-ai/dsh/docs/user/guide/plugin-market.md` lines 18–34). GitHub search found several competing directories, including [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin), [awesome-deepseek-harness](https://github.com/0xsline/awesome-deepseek-harness), and [dsh-plugin-radar](https://github.com/AdamPlatin123/dsh-plugin-radar). These are discovery aids, not official endorsement or proof of compatibility.

The following plugins were checked directly for repository contents, manifests, current releases/commits, and DSH integration. They are a focused sample, not an exhaustive census.

| Option | Verified integration and scope | Status as of 2026-12-16 and assessment |
|---|---|---|
| [**Subagent Hub**](https://github.com/ccsert/dsh-subagent-hub) | Real bundle (`dsh.bundle.patch`) adds named role presets, route guards, child-model visibility, and optional monitoring over official subagents/Teams. Manifest accepts `>=0.2.2-rc.1 <0.4`; v0.15.0 explicitly supports and tests **0.3.0-rc.2**, with intercepted model streams rather than real-provider/mobile certification. | MIT; **v0.15.0 released 2026-12-16**, recent commit same day. Strongest checked option for **role/model governance**, not a new swarm engine. Exact rc.3 remains unverified. [manifest](https://github.com/ccsert/dsh-subagent-hub/blob/main/packages/subagent-hub/package.json), [release](https://github.com/ccsert/dsh-subagent-hub/releases/tag/v0.15.0), [README/verification caveats](https://github.com/ccsert/dsh-subagent-hub/blob/main/README.en.md). |
| [**oh-my-dsh-slim**](https://github.com/ninipa/oh-my-dsh-slim) | Declarative native preset with an orchestrator, five enabled specialist roles, optional three-seat council plus synthesizer, per-role models/effort, and role-scoped MCP. It uses native background-first continuable delegation rather than adding a separate scheduler. | MIT; **v0.8.11 released 2026-12-13**, with repeated compatibility releases. Manifest admits `>=0.2.0-rc.2 <0.4.0-0`; its zero-model matrix explicitly covers **0.3.0-rc.1**, not rc.3. A strong role-preset alternative, but live provider/MCP and browser acceptance remain limited. [README/boundaries](https://github.com/ninipa/oh-my-dsh-slim/blob/main/README.md), [manifest](https://github.com/ninipa/oh-my-dsh-slim/blob/main/package.json), [release](https://github.com/ninipa/oh-my-dsh-slim/releases/tag/v0.8.11). |
| [**AgentTeams (NanmiCoder)**](https://github.com/NanmiCoder/dsh-agent-teams) | Real bundle adds a captain, pre-run roster/DAG approval, automatic dependency dispatch, direct mailbox, mixed models, and Web UI over DSH subagents. File-backed state in one process. | MIT; **v0.1.34 released 2026-12-13**, with a commit adapting to DSH 0.3.0-rc.1. Its matrix marks 0.3.0-rc.1 “preview” and recommends 0.2.2-rc.5; **0.3.0-rc.3 is not explicitly verified**. Most developed checked scheduler UI, but native Agent Teams now covers part of its board scope. [README](https://github.com/NanmiCoder/dsh-agent-teams/blob/main/README.md), [manifest](https://github.com/NanmiCoder/dsh-agent-teams/blob/main/package.json), [compatibility](https://github.com/NanmiCoder/dsh-agent-teams/blob/main/compatibility.json), [release](https://github.com/NanmiCoder/dsh-agent-teams/releases/tag/v0.1.34). |
| [**Expert Team**](https://github.com/yangdcm/dsh-expert-team) | Real bundle supplies 12 role presets, a nine-phase gated engineering pipeline, DAG fan-out, artifacts, and UI. Most protocol lives in a skill; host interception enforces selected gates. | MIT; main manifest is **1.8.0**, last commit 2026-12-10. **It declares `>=0.2.2-rc.1 <0.3.0-0`, so it is incompatible with the installed 0.3.0-rc.3** and not a candidate here without a new release. GitHub’s Releases API lists only older v1.5.1 despite newer main/package versions; do not equate main with a verified release. [README/boundaries](https://github.com/yangdcm/dsh-expert-team/blob/main/README.en.md), [manifest](https://github.com/yangdcm/dsh-expert-team/blob/main/package.json), [1.8.0 commit](https://github.com/yangdcm/dsh-expert-team/commit/6d100a97c25bc16f425554c43714b23a91edf178). |
| [**Product Subagents**](https://github.com/shaokeyibb/dsh-plugin-product-subagents) | Real bundle delegates to Codex/Claude Code/ACP with role instructions, permission ceilings, background follow-ups, and durable recovery. | MIT; **v0.4.2 released 2026-11-28**. Useful when continuable external product agents are required, but its peer range ends at 0.2.3-alpha.2 and has no 0.3.x declaration. Do not install into rc.3 without explicit compatibility evidence. [README](https://github.com/shaokeyibb/dsh-plugin-product-subagents/blob/main/README.md), [manifest](https://github.com/shaokeyibb/dsh-plugin-product-subagents/blob/main/package.json), [release](https://github.com/shaokeyibb/dsh-plugin-product-subagents/releases/tag/v0.4.2). |
| [**DSH Crew**](https://github.com/ZSeven-W/dsh-crew) | Real bundle/MCP bridge lets Claude Code/Codex/other hosts dispatch jobs into DSH Sessions, with tiers, progress, cancellation, and workspace guards. This is reverse integration (external host → DSH), not native DSH team scheduling. | MIT; latest GitHub prerelease **v0.1.0-rc.14 (2026-10-08)**, main is rc.15 dated 2026-11-10. README’s tested DSH baseline is old 0.1.1-rc.1 and no `engines.dsh` is declared; **current rc.3 compatibility unverified**. [README](https://github.com/ZSeven-W/dsh-crew/blob/main/README.md), [manifest](https://github.com/ZSeven-W/dsh-crew/blob/main/package.json), [releases](https://github.com/ZSeven-W/dsh-crew/releases). |
| [**Agent Workflow**](https://github.com/xuanyuanzhifeng/dsh-plugin-agent-workflow) | Real Web bundle, but it visualizes model requests/tool calls from Session history; it does **not** orchestrate agents. | MIT; last commit 2026-10-12, no GitHub releases returned, manifest targets DSH 0.2.0-rc.2. Exclude it from orchestration-engine recommendations. [README](https://github.com/xuanyuanzhifeng/dsh-plugin-agent-workflow/blob/main/README.md), [manifest](https://github.com/xuanyuanzhifeng/dsh-plugin-agent-workflow/blob/main/package.json). |

Additional direct checks found several projects whose names or marketing specifically claim swarm/orchestration support:

| Option | Evidence and current-host assessment |
|---|---|
| [**TT-Wang/dsh-agent-swarm**](https://github.com/TT-Wang/dsh-agent-swarm) | The most ambitious dedicated swarm implementation inspected: durable SQLite coordination, separate worktrees, independent review, declared host checks, budgets, recovery, and a sidebar. Its **0.7.0 manifest pins every DSH peer to 0.2.1-rc.2**, and the README says the host gate refuses other releases. GitHub returned no Releases. It is therefore incompatible with this rc.3 installation despite substantial engineering evidence. [README/install and limits](https://github.com/TT-Wang/dsh-agent-swarm/blob/main/README.md), [manifest](https://github.com/TT-Wang/dsh-agent-swarm/blob/main/package.json). |
| [**VukanCekic/dsh-swarm**](https://github.com/VukanCekic/dsh-swarm) | Worktree workers, fresh verifiers, and a live board/graph, but the repository has one initial public commit and no Releases. The 0.5.0 README says only 0.4.0 had a live end-to-end run, the 0.5.0 Graph layout was not tested inside the app, some containment is prompt-only, and the tested host is 0.2.2-rc.3. Not mature or verified for rc.3. [README/known limits](https://github.com/VukanCekic/dsh-swarm/blob/main/README.md), [manifest](https://github.com/VukanCekic/dsh-swarm/blob/main/package.json). |
| [**V-dev-388/dsh-swarm**](https://github.com/V-dev-388/dsh-swarm) | Shared ordered board, roster, `@mention` wake-up, and Web panel over native continuable children. The repository has three commits from 2026-12-02 and no Releases; its 0.1.0 manifest has only a lower DSH bound and its README says tested on 0.2.2-rc.5. Promising experiment, not a mature recommendation or verified rc.3 plugin. [README](https://github.com/V-dev-388/dsh-swarm/blob/main/README.md), [manifest](https://github.com/V-dev-388/dsh-swarm/blob/main/package.json). |
| [**hawk2048/oh-my-dsh**](https://github.com/hawk2048/oh-my-dsh) | A skills/commands/preset distribution mapping plan/build/review/verify modes onto native Workflow, subagents, Teams, Ralph, and goals rather than a new runtime. Main is active and package version 0.9.2, but the manifest declares no `engines.dsh`, GitHub Releases stop at v0.4.3, and exact rc.3 evidence was not found. Useful as a prompt/skill layer to evaluate, not as verified current release evidence. [README](https://github.com/hawk2048/oh-my-dsh/blob/main/README.md), [manifest](https://github.com/hawk2048/oh-my-dsh/blob/main/package.json), [releases](https://github.com/hawk2048/oh-my-dsh/releases). |

**Maturity judgment:** Subagent Hub, oh-my-dsh-slim, and NanmiCoder AgentTeams have the clearest current release/maintenance evidence among checked DSH-specific options, but none is verified against the exact installed rc.3 in this investigation. Subagent Hub has the nearest explicit host evidence (0.3.0-rc.2). Native features remain lower-risk. Directory badges such as “officially recommended” are not treated as evidence, and a feature-rich README is not a maturity claim.

## 3. General open-source frameworks that could complement DSH

These are independent application frameworks, not drop-in DSH plugins. Integration would normally be through an application/service boundary, MCP, ACP, or explicit SDK glue. **No direct DSH integration was verified for the frameworks below.**

| Framework | Concrete orchestration model and license | Current status and fit |
|---|---|---|
| [**LangGraph**](https://github.com/langchain-ai/langgraph) | Low-level stateful graph orchestration with durable execution, interrupts/human oversight, and memory; supports Python and a separate JS/TS library. MIT. | **1.3.4 released 2026-12-16**, active maintenance and extensive docs. Best checked fit for durable, resumable application workflows and explicit state machines. Some deployment/observability offerings are separate LangSmith products; the OSS graph runtime is the relevant piece. [README](https://github.com/langchain-ai/langgraph/blob/main/README.md), [release](https://github.com/langchain-ai/langgraph/releases/tag/1.3.4). |
| [**Microsoft Agent Framework**](https://github.com/microsoft/agent-framework) | Python/.NET graph workflows: sequential, concurrent, handoff, and group collaboration, with checkpointing, streaming, human-in-the-loop, and OpenTelemetry. MIT. | Official AutoGen successor; **Python 1.28.0 released 2026-12-15**, active development. Credible for new Microsoft/.NET or production workflow work, but younger than LangGraph and its provider/deployment surface needs evaluation. [README](https://github.com/microsoft/agent-framework/blob/main/README.md), [release](https://github.com/microsoft/agent-framework/releases/tag/python-1.28.0). |
| [**CrewAI**](https://github.com/crewAIInc/crewAI) | High-level role-based **Crews** for autonomous collaboration plus event-driven **Flows** for deterministic state, branching, routing, and Crew composition. MIT. | **1.15.52 released 2026-12-11**, very active release cadence and docs. Good for Python teams wanting role/task abstractions more than low-level graph control. Commercial AMP is separate; review OSS telemetry defaults and fast-moving APIs. [README](https://github.com/crewAIInc/crewAI/blob/main/README.md), [Flows](https://docs.crewai.com/v1.15.52/en/concepts/flows), [release](https://github.com/crewAIInc/crewAI/releases/tag/1.15.52). |
| [**OpenAI Agents SDK**](https://github.com/openai/openai-agents-python) | Agents-as-tools for manager-controlled delegation, handoffs for transferring the active conversation, plus ordinary code loops/parallelism, guardrails, sessions, and tracing. Provider-agnostic model support. MIT. | Actively maintained; latest stable **v0.27.0 (2026-12-09)**, with v1.0.0 alpha releases also current. Good lightweight SDK for OpenAI-compatible/agent-service applications; it is not a durable DAG engine by itself. [orchestration docs](https://openai.github.io/openai-agents-python/multi_agent/), [README](https://github.com/openai/openai-agents-python/blob/main/README.md), [stable release](https://github.com/openai/openai-agents-python/releases/tag/v0.27.0). |
| [**Ruflo (formerly claude-flow)**](https://github.com/ruvnet/ruflo) | Broad Claude Code/Codex meta-harness with MCP tools, agent/swarm commands, memory, and plugins. MIT. | **v3.88.0 released 2026-12-14**, active releases. It is relevant to Claude Code/Codex-centric users, but its scope and self-reported claims are much broader than DSH’s native need. Its own `docs/STATUS.md` snapshot is pinned to older 3.10.2/3.10.1 and May 2026, so use exact-version verification rather than treating that status page as current certification. Not recommended as a default complement without a concrete requirement and a security/scope review. [README](https://github.com/ruvnet/ruflo/blob/main/README.md), [status/caveat](https://github.com/ruvnet/ruflo/blob/main/docs/STATUS.md), [release](https://github.com/ruvnet/ruflo/releases/tag/v3.88.0). |

### Explicitly not recommended for new work

- **AutoGen:** the repository is archived and says it is no longer maintained, with no bug/security fixes or support; it directs new users to Microsoft Agent Framework. The last Python release listed was 0.7.5 on 2025-09-30. Code is MIT and docs CC-BY-4.0. [official README/archive notice](https://github.com/microsoft/autogen/blob/main/README.md), [release history](https://github.com/microsoft/autogen/releases).
- **OpenAI Swarm:** experimental/educational, stateless between calls, based on agents and handoffs. Its official README says it is replaced by the actively maintained OpenAI Agents SDK; no GitHub releases were returned. Do not adopt it for production. [official README](https://github.com/openai/swarm/blob/main/README.md).

## 4. Practical recommendation

### Use native DSH for X

1. **One or two independent bounded tasks:** plain `subagent`; use `subagent_fork` only when the child needs the parent’s completed conversation.
2. **Many independent research/audit/migration tasks with structured aggregation:** `workflow` with `parallel()`/`pipeline()` and schemas. This is the native answer to most “swarm” requests.
3. **Model-led division of work requiring a visible shared backlog and dependencies:** enable Agent Teams, assign disjoint write scopes, and explicitly message members when work must start. Do not treat the board as a deterministic scheduler or file lock.
4. **Native alternative runtimes:** use official on-demand Codex/Claude Code providers for one-shot isolation. Prefer ACP when a generic isolated ACP-compatible child is required and its capability restrictions are acceptable.
5. **Long-running same-session objectives:** use native goals rather than Ralph.

### Use official experimental plugins for Y

- Enable **Ralph** only for an explicitly requested fresh-agent iterative loop with a bounded round budget, and add independent tests/review because its completion is self-declared.
- Treat **OAR** as source-level experimental technology only. It is not a verified official optional bundle in this runtime; do not build a recommendation around installing it from the Plugins page.
- Official Codex/Claude Code on-demand bundles are appropriate for unattended one-shot tasks, not continuable teammates or DSH-managed interactive approvals.

### Consider third-party DSH plugins only for a demonstrated gap

- **Subagent Hub** for named role presets, model-route policy, and governance/monitoring.
- **oh-my-dsh-slim** for a native preset with specialist roles and an optional multi-model council.
- **NanmiCoder AgentTeams** for its richer pre-approval and automatic dependency-dispatch UI, if its preview compatibility is acceptable and tested against the exact host.

All three require a fresh rc.3 smoke test before use. Expert Team and TT-Wang Agent Swarm are excluded by their own versions/ranges; Product Subagents and DSH Crew need updated compatibility evidence. Do not install an “agent swarm” merely to duplicate native fan-out.

### Use an external framework for Z

- **LangGraph** is the strongest general recommendation for durable, resumable, stateful application workflows with explicit graph control and human interrupts.
- **Microsoft Agent Framework** is the preferred Microsoft-supported successor for new AutoGen-style Python/.NET work.
- **CrewAI** is a good higher-level Python choice when role-based Crews plus event-driven Flows match the application.
- **OpenAI Agents SDK** is a good lightweight choice for agents-as-tools/handoffs in an application that does not need a durable DAG engine.
- **Ruflo** is optional for an existing Claude Code/Codex-centric deployment, not a default DSH add-on.

Keep the external engine in its own service/process and exchange explicit tasks/results through a narrow API, MCP, or ACP. Do not assume DSH’s process-local task board, capacity slots, or file policies will govern agents running in another framework. Add independent durability, authentication, budget, sandbox, and evaluation controls at that boundary.

## Unverified / not done

- During the initial 2026-12-16 investigation, no third-party plugin was installed or executed; exact rc.3 compatibility, security, and runtime quality remained unverified for all of them. The Subagent Hub follow-up below changes only that plugin's compatibility status.
- No real Codex, Claude Code, OAR, ACP, or external-framework delegation was run.
- No stars/popularity comparison is used. Release dates and versions come from the cited GitHub releases/manifests; a main-branch package version is not silently treated as a published release.
- OAR’s upstream README was used only to characterize the source integration because its packages are absent from the installed runtime.
- The plugin-index search was targeted, not exhaustive; the table does not claim that the sampled plugins are the only DSH orchestration projects.

## Follow-up on 2026-12-17: Subagent Hub measured on rc.3

An isolated local compatibility test subsequently passed **323 unit tests, 32 default runtime assertions, 46 Team-initial assertions, 17 Team-recovery assertions, and the native-slot regression** on the exact installed `0.3.0-rc.3`. This supersedes the “unverified on rc.3” status for **Subagent Hub only**, within the limits of mocked model streams and programmatic checks. See [Subagent Hub 0.15.0 on DSH 0.3.0-rc.3](2026-12-17-subagent-hub-rc3-smoke.md) for provenance, the temporary harness-version change, peer warning, and remaining real-provider/GUI limitations.
