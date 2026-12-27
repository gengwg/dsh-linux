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
      before: `        const finish = live.finish
        if (finish.kind === 'error' || finish.kind === 'aborted') throw LlmError.fromFailure(finish.failure)`,
      after: `        const finish = live.finish
        if (finish.kind === 'error' || finish.kind === 'aborted') {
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
          continue
        }`,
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
      before: `				const finish = live.finish;
				if (finish.kind === "error" || finish.kind === "aborted") throw LlmError.fromFailure(finish.failure);`,
      after: `				const finish = live.finish;
				if (finish.kind === "error" || finish.kind === "aborted") {
					const retryPolicy = preparedCall?.retryPolicy;
					const candidates = finish.kind === "error" && retryPolicy?.mode === "normal" && retryPolicy.retryableCodes.includes(finish.failure.code) && !hasAttemptOutput(live) ? (this.loopCtx.agentLoop.config.modelFallbacks[decision.selection.provider] ?? []) : [];
					const fallback = candidates.find((candidate) => !attemptedRoutes.has(JSON.stringify([candidate.provider, candidate.model])));
					if (fallback === void 0) throw LlmError.fromFailure(finish.failure);
					this.model.select(fallback);
					decision.selection = { ...fallback };
					attemptedRoutes.add(JSON.stringify([fallback.provider, fallback.model]));
					continue;
				}`,
    },
  ],
  'lib/types/index.d.ts': [
    {
      name: 'model selection type import',
      before: `import { Context, Service } from '@deepseek-ai/cordis';`,
      after: `import type { ModelSelection } from '@deepseek-ai/dsh-agent';
import { Context, Service } from '@deepseek-ai/cordis';`,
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
    pristine: '8d10e0f32a3973e4a39925cc517762d976854c2b5c42dd939c8217edc213cd62',
    patched: '4b9bd3e7c9b2799d50ff0e2a3e78c40dd1a95099cb50d7952aed10ba89aa492e',
  },
  'src/agent.ts': {
    pristine: '9726f8daac5ff070463be954c975f3c6d488d424642a55811065507bc6ae87cf',
    patched: '7903e2b6a6a8258e7783bcda8e368b25a9a95905a4c6909c92363673807c9cad',
  },
  'lib/index.js': {
    pristine: 'cdaa75fcde86dc1e6b7380862b8d38257114bef24338096434b9c570e4058b6c',
    patched: '8279828528a1eea19c79615be053d3da928d07b82ce46cb70991864dd0c13f5a',
  },
  'lib/types/index.d.ts': {
    pristine: '8a43ce089f6552e38a4d8bb85da396e1ff48480647c07cd8eee0617fc7e6a178',
    patched: 'a4150ee12a35b68171627e3cfac11e3efcce5f8e0d1a8ea1850a2d2856066c09',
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
