import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-settings'

const HELPER_TS = `function formHasSecret(schema: z): boolean {
  if (schema.meta.role === 'secret') return true
  if (schema.inner !== undefined && formHasSecret(schema.inner)) return true
  return Object.values(schema.dict ?? {}).some(formHasSecret) || (schema.list ?? []).some(formHasSecret)
}

function isRawExpression(value: unknown): boolean {
  return value !== null && typeof value === 'object' && typeof Reflect.get(value, '__jsExpr') === 'string'
}

function formHasVolatile(schema: z): boolean {
  if (schema.meta.volatile === true) return true
  if (schema.inner !== undefined && formHasVolatile(schema.inner)) return true
  return Object.values(schema.dict ?? {}).some(formHasVolatile) || (schema.list ?? []).some(formHasVolatile)
}

/** Reject an ancestor expression whose evaluation would shadow a nested edit. */
function assertEditableExpressions(schema: z, value: unknown, volatile = false): void {
  const editable = volatile || schema.meta.volatile === true
  if (isRawExpression(value)) {
    if (!editable && formHasVolatile(schema)) throw new Error('Cannot edit beneath a non-volatile !!js expression')
    return
  }
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    if (schema.inner !== undefined) for (const child of value) assertEditableExpressions(schema.inner, child, editable)
    return
  }
  if (!isPlainObject(value)) return
  for (const [key, child] of Object.entries(value)) {
    const field = schema.dict?.[key] ?? schema.inner
    if (field !== undefined) assertEditableExpressions(field, child, editable)
  }
}

/** Interpolate only expression subtrees that cannot disclose a declared secret. */
function interpolateForm(ctx: object, schema: z, value: unknown): unknown {
  if (schema.meta.role === 'secret') return value
  if (isRawExpression(value)) {
    if (formHasSecret(schema)) throw new Error('Cannot edit beneath a !!js expression with secret fields')
    return interpolate(ctx, value)
  }
  if (Array.isArray(value)) return value.map(item => schema.inner === undefined ? item : interpolateForm(ctx, schema.inner, item))
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      const field = schema.dict?.[key] ?? schema.inner
      return [key, field === undefined ? child : interpolateForm(ctx, field, child)]
    }))
  }
  return value
}

`

const HELPER_JS = `function formHasSecret(schema) {
\tif (schema.meta.role === "secret") return true;
\tif (schema.inner !== void 0 && formHasSecret(schema.inner)) return true;
\treturn Object.values(schema.dict ?? {}).some(formHasSecret) || (schema.list ?? []).some(formHasSecret);
}
function isRawExpression(value) {
\treturn value !== null && typeof value === "object" && typeof Reflect.get(value, "__jsExpr") === "string";
}
function formHasVolatile(schema) {
\tif (schema.meta.volatile === true) return true;
\tif (schema.inner !== void 0 && formHasVolatile(schema.inner)) return true;
\treturn Object.values(schema.dict ?? {}).some(formHasVolatile) || (schema.list ?? []).some(formHasVolatile);
}
function assertEditableExpressions(schema, value, volatile = false) {
\tconst editable = volatile || schema.meta.volatile === true;
\tif (isRawExpression(value)) {
\t\tif (!editable && formHasVolatile(schema)) throw new Error("Cannot edit beneath a non-volatile !!js expression");
\t\treturn;
\t}
\tif (value === null || typeof value !== "object") return;
\tif (Array.isArray(value)) {
\t\tif (schema.inner !== void 0) for (const child of value) assertEditableExpressions(schema.inner, child, editable);
\t\treturn;
\t}
\tif (!isPlainObject(value)) return;
\tfor (const [key, child] of Object.entries(value)) {
\t\tconst field = schema.dict?.[key] ?? schema.inner;
\t\tif (field !== void 0) assertEditableExpressions(field, child, editable);
\t}
}
function interpolateForm(ctx, schema, value) {
\tif (schema.meta.role === "secret") return value;
\tif (isRawExpression(value)) {
\t\tif (formHasSecret(schema)) throw new Error("Cannot edit beneath a !!js expression with secret fields");
\t\treturn interpolate(ctx, value);
\t}
\tif (Array.isArray(value)) return value.map((item) => schema.inner === void 0 ? item : interpolateForm(ctx, schema.inner, item));
\tif (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => {
\t\tconst field = schema.dict?.[key] ?? schema.inner;
\t\treturn [key, field === void 0 ? child : interpolateForm(ctx, field, child)];
\t}));
\treturn value;
}
`

function replaceOnce(text, before, after, file) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && text.includes(after)) return text
  throw new Error(`${file}: settings expression anchor did not match exactly once`)
}

/** Evaluate !!js markers before settings path edits without materializing schema defaults. */
export function patchSettingsExpressions(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  const edit = (relative, transform) => {
    const path = join(packageRoot, relative)
    updates.set(path, transform(readFileSync(path, 'utf8'), relative))
  }

  edit('src/index.ts', (text, file) => {
    if (!text.includes(HELPER_TS)) text = replaceOnce(text,
      '/** Apply one path op to a detached section, returning the next section. */',
      `${HELPER_TS}/** Apply one path op to a detached section, returning the next section. */`,
      file)
    return replaceOnce(text,
      '      const current = projectForm(form, raw) as Record<string, unknown>\n      const base = projectForm(form, inherited) as Record<string, unknown>',
      '      // Raw !!js markers cannot receive nested edits; interpolation keeps explicit values only.\n      assertEditableExpressions(schema, raw)\n      assertEditableExpressions(schema, inherited)\n      const current = projectForm(form, interpolateForm(entry.fiber.ctx, form, raw)) as Record<string, unknown>\n      const base = projectForm(form, interpolateForm(entry.fiber.ctx, form, inherited)) as Record<string, unknown>',
      file)
  })

  edit('lib/index.js', (text, file) => {
    if (!text.includes(HELPER_JS)) text = replaceOnce(text,
      '/** Apply one path op to a detached section, returning the next section. */',
      `${HELPER_JS}/** Apply one path op to a detached section, returning the next section. */`,
      file)
    return replaceOnce(text,
      'const next = cloneJsonShaped(change(projectForm(form, raw), projectForm(form, inherited), schema));',
      'assertEditableExpressions(schema, raw);\n\t\t\tassertEditableExpressions(schema, inherited);\n\t\t\tconst next = cloneJsonShaped(change(projectForm(form, interpolateForm(entry.fiber.ctx, form, raw)), projectForm(form, interpolateForm(entry.fiber.ctx, form, inherited)), schema));',
      file)
  })

  // Stage every file first so a failed write leaves nothing patched. The renames are
  // best effort: rerunning the patch is idempotent and finishes any that did not land.
  const staged = []
  try {
    for (const [path, text] of updates) {
      const tmp = `${path}.${process.pid}.tmp`
      staged.push([tmp, path])
      writeFileSync(tmp, text)
    }
    for (const [tmp, path] of staged) renameSync(tmp, path)
  } catch (error) {
    for (const [tmp] of staged) { try { unlinkSync(tmp) } catch (cleanup) { if (cleanup.code !== 'ENOENT') console.error(`could not remove ${tmp}: ${cleanup.message}`) } }
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  patchSettingsExpressions(runtimeRoot)
  console.log(`Patched settings expressions in ${runtimeRoot}`)
}
