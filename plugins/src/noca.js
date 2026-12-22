// Optional NVIDIA NOCA Lite adapter. The NOCA CLI owns sandbox and target
// setup; this plugin exposes its route-allowlisted task commands to the model,
// asks before mutating routes, and returns screenshots as DSH attachments.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-linux-noca'
export const inject = ['tools']

export const Config = z.object({
  sandbox: z.string().default('').description('Linked NOCA Lite sandbox name.'),
  command: z.string().default('noca').description('NOCA CLI executable, absolute or on PATH.'),
  timeoutMs: z.natural().default(120000).description('Default wait for ordinary NOCA CLI calls; request and view timeouts can extend it.'),
  maxOutputChars: z.natural().default(30000).description('Model-visible response cap for NOCA JSON results.'),
})

export const SERVICES = ['computer', 'browser', 'terminal']
export const METHODS = ['GET', 'POST', 'DELETE']
export const SESSION_STATUSES = ['succeeded', 'failed', 'interrupted']
const SANDBOX_NAME = /^[a-z0-9](?:[a-z0-9-]{0,17}[a-z0-9])?$/
const ID_SEGMENT = '[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}'
const MAX_ARG_BYTES = 64 * 1024
const MAX_PARAMS = 64
const MAX_PARAM_BYTES = 16 * 1024
const PREVIEW_SIDE_CHARS = 2000
const MAX_PATH_CHARS = 1024
export const MAX_SCREENSHOT_BYTES = 20_000_000
const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const VIEW_TIMEOUT_MS = 120000
const MAX_BUFFER_BYTES = 64 * 1024 * 1024

const IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: IMAGE_MEDIA_TYPES, required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer', required: true },
        height: { type: 'integer', required: true },
      },
    },
  },
}

/** A NOCA Lite route path has no query, fragment, escapes, traversal, or control characters. */
export function validLitePath(path) {
  return typeof path === 'string' && path.startsWith('/') && !path.includes('//')
    && path.length <= MAX_PATH_CHARS
    && /^[A-Za-z0-9/_.:-]+$/.test(path)
    && !path.split('/').some((part) => part === '.' || part === '..')
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Match NOCA's route templates (`/operation/{operation_id}`) without trusting them as regexes. */
export function routePattern(path) {
  const parts = path.split(/(\{[A-Za-z_][A-Za-z0-9_]*\})/)
  return new RegExp(`^${parts.map((part) => /^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(part) ? ID_SEGMENT : escapeRegExp(part)).join('')}$`)
}

/** Validate and compile the route catalog returned by `noca sandbox tools -o json`. */
export function routeTable(catalog) {
  if (!catalog || !Array.isArray(catalog.tools)) {
    throw new Error('NOCA sandbox tools did not return a route catalog')
  }
  return catalog.tools.map((tool) => {
    if (!tool || typeof tool !== 'object'
      || !SERVICES.includes(tool.service) || !METHODS.includes(tool.method)
      || typeof tool.path !== 'string' || typeof tool.mutating !== 'boolean') {
      throw new Error('NOCA reported an invalid route in sandbox tools')
    }
    return {
      name: typeof tool.name === 'string' ? tool.name : '',
      service: tool.service,
      method: tool.method,
      path: tool.path,
      mutating: tool.mutating,
      description: typeof tool.description === 'string' ? tool.description : '',
      available: tool.available !== false,
      pattern: routePattern(tool.path),
    }
  })
}

export function matchRoute(routes, service, method, path) {
  return matchingRoutes(routes, service, method, path).find((route) => route.available !== false)
}

/** Every catalog route that could match the request, in catalog order. */
export function matchingRoutes(routes, service, method, path) {
  if (!validLitePath(path)) return []
  return (routes ?? []).filter((route) => route.service === service && route.method === method
    && route.pattern.test(path))
}

/** Why a request argument set is invalid, or undefined when it can be sent. */
export function validateRequest(args) {
  if (!args || typeof args !== 'object') return 'the request is empty'
  if (!SERVICES.includes(args.service)) return `service must be one of ${SERVICES.join(', ')}`
  if (!METHODS.includes(args.method)) return `method must be one of ${METHODS.join(', ')}`
  if (!validLitePath(args.path)) {
    return 'path must start with / and contain no query, fragment, escape, traversal, or control characters'
  }
  if (args.params !== undefined) {
    if (!Array.isArray(args.params)) return 'params must be an array of key=value strings'
    if (args.params.length > MAX_PARAMS) return `params supports at most ${MAX_PARAMS} entries`
    let paramBytes = 0
    for (const param of args.params) {
      if (typeof param !== 'string' || param.startsWith('-') || param.indexOf('=') <= 0 || /[\0]/.test(param)) {
        return 'each param must be a key=value string with a non-empty key and no leading dash'
      }
      paramBytes += Buffer.byteLength(param)
      if (paramBytes > MAX_PARAM_BYTES) return `params exceed the ${MAX_PARAM_BYTES}-byte limit`
    }
  }
  if (args.timeout !== undefined && (!Number.isInteger(args.timeout) || args.timeout < 1 || args.timeout > 600)) {
    return 'timeout must be an integer from 1 to 600 seconds'
  }
  if (args.body !== undefined) {
    let encoded
    try {
      encoded = JSON.stringify(args.body)
    } catch {
      return 'body must be JSON-serializable'
    }
    if (Buffer.byteLength(encoded) > MAX_ARG_BYTES) return `body exceeds the ${MAX_ARG_BYTES}-byte request limit`
  }
  return undefined
}

/** One compact line for an approval prompt: query and a head/tail body preview. */
export function requestPreview(args) {
  const bits = []
  // Keep the full approval reason within session-allow's 10,000-character key limit.
  if (Array.isArray(args.params) && args.params.length > 0) bits.push(`params=${previewText(args.params.join('&'))}`)
  if (args.body !== undefined) bits.push(`body=${previewText(JSON.stringify(args.body))}`)
  return bits.join(' ')
}

function previewText(value) {
  if (value.length <= PREVIEW_SIDE_CHARS * 2) return value
  const omitted = value.length - PREVIEW_SIDE_CHARS * 2
  return `${value.slice(0, PREVIEW_SIDE_CHARS)} … [${omitted} characters omitted] … ${value.slice(-PREVIEW_SIDE_CHARS)}`
}

/** Decode one NOCA screenshot, refusing malformed base64 or oversized images. */
export function decodeScreenshot(value, maxBytes = MAX_SCREENSHOT_BYTES) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error('NOCA task view returned invalid base64 screenshot data')
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0) throw new Error('NOCA task view returned an empty screenshot')
  if (bytes.length > maxBytes) throw new Error(`NOCA task view returned an oversized screenshot (${bytes.length} bytes)`)
  return bytes
}

/** Stable full-request digest for session approval keys, separate from the display preview. */
export function requestFingerprint(sandbox, args) {
  const canonical = JSON.stringify({
    sandbox,
    service: args.service,
    method: args.method,
    path: args.path,
    params: args.params ?? [],
    body: args.body,
    timeout: args.timeout ?? null,
  })
  return createHash('sha256').update(canonical).digest('hex')
}

/**
 * Decide what the model may do without an approval prompt. Only routes NOCA
 * marks non-mutating and available in its live catalog pass directly; an
 * unavailable catalog or an unknown route asks. Invalid input is refused.
 */
export function requestDecision(args, { routes, sandbox, catalogError }) {
  const why = validateRequest(args)
  if (why) return { action: 'deny', reason: `Refused NOCA request: ${why}.` }
  const preview = requestPreview(args)
  const requestKey = `request=sha256:${requestFingerprint(sandbox, args)}`
  if (!routes) {
    return {
      action: 'ask',
      reason: `NOCA could not read the route catalog for sandbox "${sandbox}"${catalogError ? ` (${clip(catalogError, 300)})` : ''}, so ${args.service} ${args.method} ${args.path} cannot be verified as read-only.${preview ? ` ${preview}` : ''} ${requestKey}`,
    }
  }
  const matches = matchingRoutes(routes, args.service, args.method, args.path)
  if (matches.length === 0) {
    return {
      action: 'ask',
      reason: `NOCA ${args.service} ${args.method} ${args.path} on sandbox "${sandbox}" is not in the route catalog, so it may change the target.${preview ? ` ${preview}` : ''} ${requestKey}`,
    }
  }
  const blocking = matches.find((route) => route.mutating)
    ?? matches.find((route) => route.available === false)
  if (!blocking) {
    const route = matches.find((route) => route.path === args.path) ?? matches[0]
    return { action: 'allow', route }
  }
  const detail = blocking.mutating ? `may change the target (${blocking.name})` : `is not available in the route catalog (${blocking.name})`
  return {
    action: 'ask',
    reason: `NOCA ${args.service} ${args.method} ${args.path} on sandbox "${sandbox}" ${detail}.${preview ? ` ${preview}` : ''} ${requestKey}`,
  }
}

export function clip(value, max) {
  return value.length > max ? `${value.slice(0, max)}… (${value.length - max} more characters cut)` : value
}

function imageRefFromValue(image) {
  return {
    attachmentId: image.attachmentId,
    mediaType: image.mediaType,
    bytes: image.bytes,
    width: image.width,
    height: image.height,
    ...image.name === undefined ? {} : { name: image.name },
    ...image.originalDimensions === undefined ? {} : {
      originalDimensions: { ...image.originalDimensions },
    },
  }
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function boundOutput(value, maxChars) {
  const serialized = JSON.stringify(value)
  if (serialized.length <= maxChars) return value
  return {
    truncated: true,
    note: `NOCA response was ${serialized.length} characters; showing the first ${maxChars}. Narrow the request to see the rest.`,
    preview: serialized.slice(0, maxChars),
  }
}

/** Run one NOCA CLI command without a shell. */
export function runNoca(command, args, { env = process.env, signal, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile(command, args, {
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      signal,
      maxBuffer: MAX_BUFFER_BYTES,
      encoding: 'utf8',
      env,
    }, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : null) : 0
      resolve({ exitCode, stdout: stdout ?? '', stderr: stderr ?? '', error })
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end()
  })
}

function nocaFailure(result, label, command) {
  if (result.error?.code === 'ENOENT') {
    return new Error(`NOCA CLI not found at "${command}". Install NOCA or set noca.command in settings.json to its path.`)
  }
  const detail = clip((result.stderr || result.stdout || result.error?.message || '').trim(), 2000)
  const status = result.error?.killed ? 'timed out' : `exit ${result.exitCode ?? 1}`
  return new Error(`NOCA ${label} failed (${status})${detail ? `: ${detail}` : ''}`)
}

function parseNocaJson(result, label, command) {
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(`NOCA ${label} returned invalid JSON: ${clip(result.stdout.trim(), 500)}`)
  }
}

function noSession(result) {
  return /(?:session_not_found|no_running_session)/.test(`${result.stderr}\n${result.stdout}`)
}

export function apply(ctx, config) {
  if (!config.sandbox || !config.command) return
  if (!SANDBOX_NAME.test(config.sandbox)) {
    console.error(`[noca] invalid sandbox name ${JSON.stringify(config.sandbox)}; expected lowercase letters, digits and hyphens, starting and ending with a letter or digit, at most 19 characters`)
    return
  }
  const command = config.command
  const sandbox = config.sandbox
  let tail = Promise.resolve()
  const enqueue = (work) => {
    const run = tail.then(work, work)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
  const run = (args, { signal, timeoutMs = config.timeoutMs } = {}) =>
    runNoca(command, args, { signal, timeoutMs })

  async function loadCatalog({ signal } = {}) {
    const result = await run(['sandbox', 'tools', sandbox, '-o', 'json'], { signal })
    if (result.exitCode !== 0) throw nocaFailure(result, 'sandbox tools', command)
    return routeTable(parseNocaJson(result, 'sandbox tools', command))
  }

  async function sessionStatus({ signal } = {}) {
    const result = await run(['task', 'session', 'status', sandbox, '-o', 'json'], { signal })
    if (result.exitCode !== 0) {
      if (noSession(result)) return { status: 'none' }
      throw nocaFailure(result, 'session status', command)
    }
    return parseNocaJson(result, 'session status', command)
  }

  async function startSession({ signal } = {}) {
    const result = await run(['task', 'session', 'start', sandbox, '-o', 'json'], { signal })
    if (result.exitCode === 0) return parseNocaJson(result, 'session start', command)
    if (/session_running/.test(`${result.stderr}\n${result.stdout}`)) {
      const current = await sessionStatus({ signal })
      if (current.status === 'running') return current
    }
    throw nocaFailure(result, 'session start', command)
  }

  async function ensureSession({ signal } = {}) {
    const current = await sessionStatus({ signal })
    if (current.status === 'running') return current
    return startSession({ signal })
  }

  async function view(exec) {
    const attachments = ctx.get('attachments')
    if (attachments === undefined) {
      throw new ToolContextUnavailableError('NOCA screenshots require DSH attachment storage, which is not mounted in this profile')
    }
    return enqueue(async () => {
      await ensureSession({ signal: exec.signal })
      const result = await run(['task', 'view', sandbox, '-o', 'json'], {
        signal: exec.signal,
        timeoutMs: Math.max(config.timeoutMs, VIEW_TIMEOUT_MS),
      })
      if (result.exitCode !== 0) throw nocaFailure(result, 'task view', command)
      const data = parseNocaJson(result, 'task view', command)
      if (typeof data?.state_id !== 'string' || !data.state_id) {
        throw new Error('NOCA task view did not return a state_id; capture a fresh view before acting')
      }
      if (typeof data.screenshot !== 'string' || !data.screenshot) {
        throw new Error('NOCA task view did not return a screenshot')
      }
      const mediaType = IMAGE_MEDIA_TYPES.includes(data.media_type) ? data.media_type : 'image/png'
      const bytes = decodeScreenshot(data.screenshot)
      const ref = await attachments.saveImage({ data: bytes, mediaType, name: 'noca-desktop.png' })
      return {
        state_id: data.state_id,
        width: ref.width,
        height: ref.height,
        image: {
          attachmentId: ref.attachmentId,
          mediaType: ref.mediaType,
          bytes: ref.bytes,
          width: ref.width,
          height: ref.height,
          ...ref.name === undefined ? {} : { name: ref.name },
          ...ref.originalDimensions === undefined ? {} : {
            originalDimensions: { ...ref.originalDimensions },
          },
        },
      }
    })
  }

  async function request(args, exec) {
    const why = validateRequest(args)
    if (why) throw new Error(`Refused NOCA request: ${why}.`)
    if (args.service === 'computer' && args.method === 'GET' && args.path === '/screenshot/') {
      throw new Error('Use noca_view to capture a desktop screenshot as an image.')
    }
    return enqueue(async () => {
      await ensureSession({ signal: exec.signal })
      const argv = ['task', 'send', sandbox, '--service', args.service, '--method', args.method, '--path', args.path]
      for (const param of args.params ?? []) argv.push('--param', param)
      if (args.body !== undefined) argv.push('--json', JSON.stringify(args.body))
      if (args.timeout !== undefined) argv.push('--timeout', String(args.timeout))
      argv.push('-o', 'json')
      const serviceTimeout = args.timeout ?? 60
      // NOCA adds a 30s exec margin; allow the service timeout plus that slack, capped at 15 minutes.
      const waitMs = Math.min((serviceTimeout + 30) * 1000, 15 * 60 * 1000)
      const result = await run(argv, {
        signal: exec.signal,
        timeoutMs: Math.max(config.timeoutMs, waitMs),
      })
      if (result.exitCode !== 0) throw nocaFailure(result, `${args.service} ${args.method} ${args.path}`, command)
      return boundOutput(parseNocaJson(result, `${args.service} ${args.method} ${args.path}`, command), config.maxOutputChars)
    })
  }

  async function sessionTool(args, exec) {
    if (!['start', 'status', 'terminate'].includes(args.action)) {
      throw new Error('action must be one of start, status or terminate')
    }
    if (args.action !== 'terminate' && args.finalStatus !== undefined) {
      throw new Error('finalStatus applies only to terminate')
    }
    const finalStatus = args.finalStatus ?? 'succeeded'
    if (!SESSION_STATUSES.includes(finalStatus)) {
      throw new Error(`finalStatus must be one of ${SESSION_STATUSES.join(', ')}`)
    }
    return enqueue(async () => {
      if (args.action === 'start') {
        return boundOutput(await ensureSession({ signal: exec.signal }), config.maxOutputChars)
      }
      if (args.action === 'status') {
        return boundOutput(await sessionStatus({ signal: exec.signal }), config.maxOutputChars)
      }
      const result = await run(['task', 'session', 'terminate', sandbox, '--status', finalStatus, '-o', 'json'], { signal: exec.signal })
      if (result.exitCode !== 0) {
        if (noSession(result)) return { status: 'none' }
        throw nocaFailure(result, 'session terminate', command)
      }
      return boundOutput(parseNocaJson(result, 'session terminate', command), config.maxOutputChars)
    })
  }

  async function tools(args, exec) {
    if (args.service !== undefined && !SERVICES.includes(args.service)) {
      throw new Error(`service must be one of ${SERVICES.join(', ')}`)
    }
    const table = await loadCatalog({ signal: exec.signal })
    const selected = table
      .filter((route) => args.service === undefined || route.service === args.service)
      .map((route) => ({
        name: route.name,
        service: route.service,
        method: route.method,
        path: route.path,
        mutating: route.mutating,
        description: route.description,
      }))
    return boundOutput({ sandbox, tools: selected }, config.maxOutputChars)
  }

  ctx.tools.register(defineTool({
    name: 'noca_view',
    description: 'Capture the configured NOCA target desktop as an image and return its state_id and dimensions. Does not change the target; starts a Lite session if none is running. Use the state_id in computer action requests and take a new view after UI changes. The image requires an image-capable model route.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          state_id: { type: 'string', required: true },
          width: { type: 'integer', required: true },
          height: { type: 'integer', required: true },
          image: IMAGE_SCHEMA,
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `NOCA desktop screenshot, ${value.width}x${value.height}px. Use state_id "${value.state_id}" in computer action requests.` },
        { type: 'image', attachment: imageRefFromValue(value.image) },
      ],
    },
    async execute(_args, exec) {
      return view(exec)
    },
    presentCall: () => ({ card: 'generic', title: 'NOCA desktop view' }),
  }))

  ctx.tools.register(defineTool({
    name: 'noca_request',
    description: `Send one NOCA Lite controller request to sandbox "${sandbox}". Starts a Lite session if none is running. Call noca_tools first to see allowed routes and whether each mutates the target. Non-mutating routes run immediately; every mutating or uncatalogued route waits for the user's approval. Paths contain no query string; pass query parameters separately. HTTP error statuses are data: inspect status_code and body. Use noca_view for screenshots.`,
    parameters: {
      service: { type: 'string', required: true, enum: SERVICES, description: 'Controller service.' },
      method: { type: 'string', required: true, enum: METHODS, description: 'HTTP method from the route catalog.' },
      path: { type: 'string', required: true, description: 'Route path from noca_tools, such as "/mouse/click" or "/state/get_current_state".' },
      body: { type: 'json', description: 'JSON request body; omit for routes without a body.' },
      params: { type: 'array', items: { type: 'string' }, description: 'Repeatable query parameters, each "key=value".' },
      timeout: { type: 'integer', description: 'Target service timeout in seconds, 1 through 600. Defaults to 60.' },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec) {
      return request(args, exec)
    },
    presentCall: (args) => ({ card: 'generic', title: `NOCA ${args.service} ${args.method} ${args.path}`, rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'noca_session',
    description: `Inspect, start, or terminate the NOCA Lite session for sandbox "${sandbox}". noca_view and noca_request start a session automatically; start is idempotent and returns the running session. Terminating waits for approval, records a final status, and does not undo actions or cancel controller work.`,
    parameters: {
      action: { type: 'string', required: true, enum: ['start', 'status', 'terminate'], description: 'Session operation.' },
      finalStatus: { type: 'string', enum: SESSION_STATUSES, description: 'Final status for terminate; defaults to succeeded.' },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec) {
      return sessionTool(args, exec)
    },
    presentCall: (args) => ({ card: 'generic', title: `NOCA session ${args.action}` }),
  }))

  ctx.tools.register(defineTool({
    name: 'noca_tools',
    description: `List the controller routes NOCA Lite allows on sandbox "${sandbox}", including each route's service, method, path, mutating flag, and description. Read-only. Use the mutating flag to understand which calls will ask for approval.`,
    parameters: {
      service: { type: 'string', enum: SERVICES, description: 'Optional service filter.' },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec) {
      return tools(args, exec)
    },
    presentCall: (args) => ({ card: 'generic', title: `NOCA routes${args.service ? ` (${args.service})` : ''}` }),
  }))

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'noca_session') {
      if (exec.arguments?.action === 'terminate') {
        const finalStatus = exec.arguments?.finalStatus ?? 'succeeded'
        return {
          kind: 'ask',
          reason: `End the NOCA Lite session on sandbox "${sandbox}" with final status "${finalStatus}". This affects every DSH session using this sandbox.`,
        }
      }
      return next()
    }
    if (exec.name !== 'noca_request') return next()
    const args = exec.arguments
    const why = validateRequest(args)
    if (why) return { kind: 'deny', reason: `Refused NOCA request: ${why}.` }
    let table
    let catalogError
    try {
      table = await loadCatalog({ signal: exec.signal })
    } catch (error) {
      catalogError = error?.message ?? String(error)
    }
    const verdict = requestDecision(args, { routes: table, sandbox, catalogError })
    if (verdict.action === 'deny') return { kind: 'deny', reason: verdict.reason }
    if (verdict.action === 'ask') return { kind: 'ask', reason: verdict.reason }
    return next()
  })
}
