// Teamwork opts in through two existing creation seams: a preset recorded in
// the Session header, and an explicit preset selection in the composer.
export const name = 'dsh-linux-teamwork'
export const inject = ['agentTeams', 'agents', 'agentPresets']

export function apply(ctx) {
  const enabledByPreset = new Set()
  const save = (agent, enabled, { defer, signal } = {}) => {
    if (enabled) enabledByPreset.add(agent.id)
    else enabledByPreset.delete(agent.id)
    const persist = () => (signal === undefined
      ? ctx.agentTeams.setEnabled(agent, enabled)
      : ctx.agentTeams.setEnabled(agent, enabled, signal)
    ).catch((error) => {
      if (enabled) enabledByPreset.delete(agent.id)
      ctx.logger?.warn(`Teamwork activation failed: ${error.message}`)
    })
    // Selection events append on this same Session; do not nest a flush there.
    if (defer) setImmediate(persist)
    else return persist()
  }

  ctx.on('agent-preset/selected', (sessionId, preset) => {
    const agent = ctx.agents.get(sessionId)
    if (!agent || agent.session.header.origin === 'subagent') return
    if (preset === 'teamwork') save(agent, true, { defer: true })
    else if (enabledByPreset.has(sessionId)) save(agent, false, { defer: true })
  })

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (source !== 'startup' || agent.session.header.origin === 'subagent') return
    if (ctx.agentPresets.presetForSession(agent.session) !== 'teamwork') return
    await save(agent, true, { signal })
  })
}
