// `/rename <title>` names the current session; a bare `/rename` regenerates
// the automatic title. Both run on the host without a model turn and work
// mid-task; only the bare form makes one small title-model request. The title
// service owns normalization, pinning (a user title stops automatic revisions)
// and the durable event.

export const name = 'dsh-linux-rename-command'
export const inject = ['commands', 'sessionTitle']

/**
 * Run one `/rename` invocation against the session title service.
 * @param titles - the host's `sessionTitle` service.
 * @param invocation - the command invocation: receiving agent, raw input, signal.
 * @returns the command result the composer shows.
 */
export async function runRename(titles, { agent, rawInput, signal }) {
  const requested = rawInput.trim()
  try {
    if (requested !== '') {
      const accepted = titles.rename(agent.session, requested)
      return { kind: 'success', text: `Renamed to "${accepted.title}".` }
    }
    const refreshed = await titles.refresh(agent.session, signal)
    if (refreshed === undefined) {
      return { kind: 'error', text: 'Nothing to name this session from yet. Use /rename <title>.' }
    }
    return { kind: 'success', text: `Title regenerated: "${refreshed.title}". Use /rename <title> to set your own.` }
  } catch (error) {
    // Title generation refuses sessions whose prompts exceed its input cap.
    const hint = requested === '' ? ' Use /rename <title> to set one.' : ''
    return { kind: 'error', text: `Rename failed: ${error.message}.${hint}` }
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.commands.register({
    name: 'rename',
    description: 'Rename this session, or regenerate its title when no name is given',
    input: { hint: '[title]' },
    // The session/title event already carries the new title.
    recordInput: false,
    handler: (invocation) => runRename(ctx.sessionTitle, invocation),
  }), 'dsh-linux-rename-command: command')
}
