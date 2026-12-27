// Upstream sends some side requests to DeepSeek whatever model the session
// uses. The bundle keeps each one on the session's model, so a task a new dsh
// adds must be pinned too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const runtime = new URL('../../runtime/', import.meta.url).pathname
const YAML = createRequire(join(runtime, 'package.json'))('yaml')
const jsTag = { tag: 'tag:yaml.org,2002:js', identify: () => true, resolve: (src) => src }

test('every side request upstream would send to the auxiliary model stays on the session model', () => {
  const scope = join(runtime, 'node_modules/@deepseek-ai')
  const tasks = new Set()
  for (const name of readdirSync(scope)) {
    const lib = join(scope, name, 'lib')
    if (!existsSync(lib)) continue
    for (const file of readdirSync(lib).filter((f) => f.endsWith('.js'))) {
      for (const [, id] of readFileSync(join(lib, file), 'utf8').matchAll(/id: ["']([a-z-]+)["'],\s*defaultModel: ["']auxiliary["']/g)) tasks.add(id)
    }
  }
  assert.ok(tasks.has('session-title'), `upstream's task declarations were not recognized: ${[...tasks]}`)
  const rows = YAML.parse(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), { customTags: [jsTag] })
  const pinned = rows.filter((row) => row.id?.startsWith('auxiliary-model-') && row.config?.model === 'primary')
  assert.deepEqual(pinned.map((row) => row.id).sort(), [...tasks].map((id) => `auxiliary-model-${id}`).sort())
})
