# Auto review user-interaction overlay for DSH 0.3.0-rc.3

This overlay ports the upstream `auto-review-user-interaction` behavior (commits
`0ca0861b80` and `4647645db9` on branch `auto-review-user-interaction`) onto the
installed DSH 0.3.0-rc.3 runtime.

## What it does

- Adds `userInteraction?: true` metadata to `ToolDefinition` and `DefineToolOptions`
- Marks `ask_user_question` and `exit_plan_mode` tools as `userInteraction: true`
- Patches Auto review to bypass the LLM reviewer for interaction-only calls while
  still running downstream policy
- Surfaces validated user answers as `user-instruction` history entries in the
  Auto review snapshot

## API adaptations from upstream

The installed 0.3.0-rc.3 exposes the actual scoped tool definition as
`exec.definition`. The overlay checks that value instead of the upstream's
`ctx.tools.executable(name, scope, toolSet)`, so Native and PTC inner calls both
use the definition selected before policy, including unmarked scoped shadows.

## Files

12 files across 4 packages:

| Package | Files |
|---------|-------|
| `dsh-tools` | `src/contracts.ts`, `src/schema.ts`, `lib/index.js`, `lib/types/contracts.d.ts`, `lib/types/schema.d.ts` |
| `dsh-tool-ask-user` | `src/index.ts`, `src/timed.ts`, `lib/index.js` |
| `dsh-plan-mode` | `src/index.ts`, `lib/index.js` |
| `dsh-experimental-auto-review` | `src/index.ts`, `lib/index.js` |

## Apply

```sh
scripts/apply-auto-review-overlay.sh /opt/dsh-linux/resources/runtime/node_modules
```

With a custom backup directory:

```sh
scripts/apply-auto-review-overlay.sh /opt/dsh-linux/resources/runtime/node_modules /path/to/backup
```

## Important

- The original `/opt/dsh-linux` installation is **never modified** by this overlay.
  The apply script backs up affected packages before copying.
- Both `src/` (TypeScript) and `lib/` (compiled JS) are patched in tandem because
  the installed runtime has no build tooling.
- The overlay is verified byte-identical to the working `dsh-linux-local` files.
