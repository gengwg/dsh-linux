// Deny a fixed set of tools for the agents of one preset. The Review mode uses
// it to remove file-mutation tools: the persona alone only asks the model not
// to edit, this makes it so.
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-linux-tool-policy'
export const inject = ['tools']

export const Config = z.object({
  deny: z.array(z.string()).default([]).description('Tool names refused outright.'),
  reason: z.string().default('This tool is not available in the current mode.')
    .description('Message returned to the model when a denied tool is called.'),
})

export function apply(ctx, config) {
  const denied = new Set(config.deny)
  ctx.tools.guard((exec) => (denied.has(exec.name) ? `${config.reason} (${exec.name})` : undefined))
}
