export const IMPORT_PATH = '/api/dsh-linux-session-import'
export const IMPORT_LIMITS_PATH = '/api/dsh-linux-session-import/limits'
export const MAX_BODY_BYTES = 64 * 1024

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
}

export async function readJsonValue(request, limit = MAX_BODY_BYTES) {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'content type must be application/json')
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > limit) {
    await request.body?.cancel()
    throw new HttpError(413, 'request body is too large')
  }
  const reader = request.body?.getReader()
  const chunks = []
  let total = 0
  if (reader) {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      total += chunk.value.byteLength
      if (total > limit) {
        await reader.cancel()
        throw new HttpError(413, 'request body is too large')
      }
      chunks.push(chunk.value)
    }
  }
  let value
  try { value = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) } catch { throw new HttpError(400, 'request body must be valid JSON') }
  return value
}

export async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  const value = await readJsonValue(request, limit)
  if (!value || typeof value !== 'object' || !Array.isArray(value.selections)) throw new HttpError(400, 'selections must be an array')
  return value.selections
}
