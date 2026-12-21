import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commitRuntimeUpdates } from './patch-session-workspace-move.mjs'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-agent-loop'
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

export const MODEL_FAILOVER_EDITS = {
  'src/index.ts': [
    {
      name: 'brand and effort imports',
      before: `import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
`,
      after: `import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
`,
    },
    {
      name: 'model selection type import',
      before: `  SessionStartSource,
  ModelSelectionProjectionState,
`,
      after: `  SessionStartSource,
  ModelSelection,
  ModelSelectionProjectionState,
`,
    },
    {
      name: 'configuration interface',
      before: `  maxParallelToolCalls: Volatile<number>
  /**
   * Ignored at startup.`,
      after: `  maxParallelToolCalls: Volatile<number>
  /** Ordered fallback selections by source provider. */
  readonly modelFallbacks: Readonly<Record<string, readonly ModelSelection[]>>
  /**
   * Ignored at startup.`,
    },
    {
      name: 'configuration schema',
      before: `const profileConfig = z.object({
  maxParallelToolCalls: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL_TOOL_CALLS).volatile(),
  agents: z.any<unknown>().description('Deprecated and ignored. Create and resume Agents through ctx.agents.'),
})`,
      after: `const modelFallbackSelection = z.object({
  provider: z.string().min(1).required(),
  model: z.string().min(1).required(),
  reasoningEffort: z.transform(z.string().min(1), brandString<ReasoningEffortId>),
})

const profileConfig = z.object({
  maxParallelToolCalls: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL_TOOL_CALLS).volatile(),
  modelFallbacks: z.dict(z.array(modelFallbackSelection)).default({}),
  agents: z.any<unknown>().description('Deprecated and ignored. Create and resume Agents through ctx.agents.'),
})`,
    },
    {
      name: 'constructor input',
      before: `  constructor(ctx: Context, { agents, maxParallelToolCalls }: ReturnType<typeof profileConfig>) {`,
      after: `  constructor(ctx: Context, { agents, maxParallelToolCalls, modelFallbacks }: ReturnType<typeof profileConfig>) {`,
    },
    {
      name: 'constructor value',
      before: `    this.config = { maxParallelToolCalls }`,
      after: `    this.config = { maxParallelToolCalls, modelFallbacks }`,
    },
  ],
  'src/agent.ts': [
    {
      name: 'attempt output guard',
      before: `}

/**
 * Read the cause \`cancel()\` passed when aborting a loop-owned signal, copying`,
      after: `}

/** Any assembled block makes cross-provider replay unsafe; unknown open blocks fail closed. */
function hasAttemptOutput(live: AssistantStreamAttempt): boolean {
  try { return live.blocks().length > 0 } catch { return true }
}

/**
 * Read the cause \`cancel()\` passed when aborting a loop-owned signal, copying`,
    },
    {
      name: 'attempted route set',
      before: `    const { assembly } = decision
    let firstAttempt = true
    while (true) {`,
      after: `    const { assembly } = decision
    const attemptedRoutes = new Set([JSON.stringify([decision.selection.provider, decision.selection.model])])
    let firstAttempt = true
    while (true) {`,
    },
    {
      name: 'fallback recovery',
      before: `          signal.throwIfAborted()
          if (action?.kind !== 'retry') {
            throw LlmError.fromFailure(finish.failure)
          }
          continue`,
      after: `          signal.throwIfAborted()
          if (action?.kind === 'retry') continue
          const retryPolicy = preparedCall?.retryPolicy
          const candidates = finish.kind === 'error'
            && retryPolicy?.mode === 'normal'
            && retryPolicy.retryableCodes.includes(finish.failure.code)
            && !hasAttemptOutput(live)
            ? (this.loopCtx.agentLoop.config.modelFallbacks[decision.selection.provider] ?? [])
            : []
          const fallback = candidates.find(candidate => !attemptedRoutes.has(JSON.stringify([candidate.provider, candidate.model])))
          if (fallback === undefined) throw LlmError.fromFailure(finish.failure)
          this.model.select(fallback)
          decision.selection = { ...fallback }
          attemptedRoutes.add(JSON.stringify([fallback.provider, fallback.model]))
          continue`,
    },
  ],
  'lib/index.js': [
    {
      name: 'attempt output guard',
      before: `	return proposal;
}
/**
* Read the cause \`cancel()\` passed when aborting a loop-owned signal, copying`,
      after: `	return proposal;
}
/** Any assembled block makes cross-provider replay unsafe; unknown open blocks fail closed. */
function hasAttemptOutput(live) {
	try {
		return live.blocks().length > 0;
	} catch {
		return true;
	}
}
/**
* Read the cause \`cancel()\` passed when aborting a loop-owned signal, copying`,
    },
    {
      name: 'configuration schema',
      before: `const profileConfig = z.object({
	maxParallelToolCalls: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL_TOOL_CALLS).volatile(),
	agents: z.any().description("Deprecated and ignored. Create and resume Agents through ctx.agents.")
});`,
      after: `const modelFallbackSelection = z.object({
	provider: z.string().min(1).required(),
	model: z.string().min(1).required(),
	reasoningEffort: z.transform(z.string().min(1), brandString)
});
const profileConfig = z.object({
	maxParallelToolCalls: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL_TOOL_CALLS).volatile(),
	modelFallbacks: z.dict(z.array(modelFallbackSelection)).default({}),
	agents: z.any().description("Deprecated and ignored. Create and resume Agents through ctx.agents.")
});`,
    },
    {
      name: 'constructor input',
      before: `	constructor(ctx, { agents, maxParallelToolCalls }) {`,
      after: `	constructor(ctx, { agents, maxParallelToolCalls, modelFallbacks }) {`,
    },
    {
      name: 'constructor value',
      before: `		this.config = { maxParallelToolCalls };`,
      after: `		this.config = { maxParallelToolCalls, modelFallbacks };`,
    },
    {
      name: 'attempted route set',
      before: `		const { assembly } = decision;
		let firstAttempt = true;
		while (true) {`,
      after: `		const { assembly } = decision;
		const attemptedRoutes = new Set([JSON.stringify([decision.selection.provider, decision.selection.model])]);
		let firstAttempt = true;
		while (true) {`,
    },
    {
      name: 'fallback recovery',
      before: `					signal.throwIfAborted();
					if (action?.kind !== "retry") throw LlmError.fromFailure(finish.failure);
					continue;`,
      after: `					signal.throwIfAborted();
					if (action?.kind === "retry") continue;
					const retryPolicy = preparedCall?.retryPolicy;
					const candidates = finish.kind === "error" && retryPolicy?.mode === "normal" && retryPolicy.retryableCodes.includes(finish.failure.code) && !hasAttemptOutput(live) ? (this.loopCtx.agentLoop.config.modelFallbacks[decision.selection.provider] ?? []) : [];
					const fallback = candidates.find((candidate) => !attemptedRoutes.has(JSON.stringify([candidate.provider, candidate.model])));
					if (fallback === void 0) throw LlmError.fromFailure(finish.failure);
					this.model.select(fallback);
					decision.selection = { ...fallback };
					attemptedRoutes.add(JSON.stringify([fallback.provider, fallback.model]));
					continue;`,
    },
  ],
  'lib/types/index.d.ts': [
    {
      name: 'model selection type import',
      before: `import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent';`,
      after: `import type { Agent, AgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent';`,
    },
    {
      name: 'configuration interface',
      before: `    maxParallelToolCalls: Volatile<number>;
    /**
     * Ignored at startup.`,
      after: `    maxParallelToolCalls: Volatile<number>;
    /** Ordered fallback selections by source provider. */
    readonly modelFallbacks: Readonly<Record<string, readonly ModelSelection[]>>;
    /**
     * Ignored at startup.`,
    },
    {
      name: 'configuration input',
      before: `        maxParallelToolCalls?: number;
        agents?: unknown;`,
      after: `        maxParallelToolCalls?: number;
        modelFallbacks?: Record<string, ModelSelection[]>;
        agents?: unknown;`,
    },
  ],
}

const EXPECTED = {
  'src/index.ts': {
    pristine: 'e3b6cac8c83e6d801266d3128e47bfbb4ad02b16bb260530603048d60d4e53b6',
    patched: '0c6c19617e190ef0b78ff742ced1bbdd3fd71c83f4cfc6f927bfc0786b5b566b',
  },
  'src/agent.ts': {
    pristine: '6e898110ede40ecd996d4a2fdc3441a8b4318b5a89ce8f90af521de4b93d3ae2',
    patched: 'd54146dfa50d2cbcc11486dbb2d730bbc8d35b96badeeef10762904ca13d3df8',
  },
  'lib/index.js': {
    pristine: '0fd3fdba8bc06c1b88e364495b93ee19809f6ea55eb9d00ab52268b2dc3c14d0',
    patched: 'de73fc42122eed3535e587e33ded3508241fef62f922c8739bd49981c882d8c5',
  },
  'lib/types/index.d.ts': {
    pristine: 'bb2636e24f13f9daa6f327eb085b68509b8431bb41e9614033e03792ada4c91f',
    patched: 'c721563e4bfd2060cee24512f747d68955b38d8dd06c7befd4f75226f9d25982',
  },
}

function transform(text, edits, file) {
  for (const edit of edits) {
    const count = text.split(edit.before).length - 1
    if (count === 1) text = text.replace(edit.before, edit.after)
    else if (count === 0 && text.includes(edit.after)) continue
    else throw new Error(`${file}: model failover ${edit.name} anchor did not match exactly once`)
  }
  return text
}

/** Patch the pinned agent loop without changing behavior when no fallbacks are configured. */
export function patchModelFailover(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  for (const [relative, edits] of Object.entries(MODEL_FAILOVER_EDITS)) {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    const beforeHash = sha256(original)
    const expected = EXPECTED[relative]
    if (beforeHash === expected.patched) {
      updates.set(path, original)
      continue
    }
    if (beforeHash !== expected.pristine) throw new Error(`${relative}: model failover content anchor is unrecognized`)
    const updated = transform(original, edits, relative)
    if (sha256(updated) !== expected.patched) throw new Error(`${relative}: model failover patched content hash mismatch`)
    updates.set(path, updated)
  }
  commitRuntimeUpdates(updates)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  try {
    patchModelFailover(runtimeRoot)
    console.log(`Patched model failover in ${runtimeRoot}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
