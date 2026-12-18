// Auto is a distribution default, not an upstream settings preset. Restrict it
// to fresh root agents so resume, compaction, and delegated children keep their policy.
export const name = 'dsh-linux-default-auto'
export const inject = ['permissionPresets']

export function apply(ctx) {
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup' || agent.session.header.origin === 'subagent') return
    ctx.permissionPresets.set(agent.session, 'auto')
  })
}
