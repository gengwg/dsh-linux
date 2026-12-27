import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commitRuntimeUpdates } from './patch-session-workspace-move.mjs'

const PACKAGE = 'node_modules/@deepseek-ai/dsh-client-ui-settings-account'
const localizedAccount = new Map([
  ['Signed in to DeepSeek', 'DeepSeek account'],
  ['已登录 DeepSeek', 'DeepSeek 账号'],
  ['DeepSeek にログイン済み', 'DeepSeek アカウント'],
  ['Iniciado sesión en DeepSeek', 'Cuenta de DeepSeek'],
  ['Connecté à DeepSeek', 'Compte DeepSeek'],
  ['Angemeldet bei DeepSeek', 'DeepSeek-Konto'],
  ['Выполнен вход в DeepSeek', 'Аккаунт DeepSeek'],
  ['Conectado em DeepSeek', 'Conta DeepSeek'],
])

function replaceOnce(text, before, after, file, name) {
  const count = text.split(before).length - 1
  if (count === 1) return text.replace(before, after)
  if (count === 0 && (after === '' || text.includes(after))) return text
  throw new Error(`${file}: account launcher ${name} anchor did not match exactly once`)
}

function forbid(text, marker, file, name) {
  if (text.includes(marker)) throw new Error(`${file}: account launcher ${name} anchor did not match exactly once`)
}

/** Patch the published account component without replacing its account operations. */
export function patchAccountLauncher(runtimeRoot) {
  const packageRoot = join(runtimeRoot, PACKAGE)
  const updates = new Map()
  const edit = (relative, transform) => {
    const path = join(packageRoot, relative)
    const original = readFileSync(path, 'utf8')
    updates.set(path, transform(original, relative))
  }
  const replace = (text, before, after, file, name) => replaceOnce(text, before, after, file, name)

  edit('src/client/AccountMenu.tsx', (text, file) => {
    text = replace(text, 'Toast, Menu, IconEllipsisOutlineMedium',
      'Toast, Menu, IconChevronRightOutlineMedium, IconEllipsisOutlineMedium', file, 'icon import')
    text = replace(text, '<div className={css.root} data-inset={signedIn && wide}>',
      '<div className={css.root}>', file, 'root inset')
    text = replace(text, "data-signed-out={!signedIn} aria-label={t('menu')}",
      "data-signed-out={!signedIn} aria-label={signedIn && label ? `${label}, ${t('menu')}` : t('menu')}",
      file, 'accessible label')
    text = replace(text, `        {wide && <span className={css.label}>{signedIn ? label : t('more')}</span>}
      </button>}
      items={[
        { id: 'settings',`, `        {wide && <span className={css.label}>{signedIn ? label : t('more')}</span>}
        {wide && signedIn && <IconChevronRightOutlineMedium size={14} className={css.chevron} />}
      </button>}
      items={[
        ...(signedIn ? [{ type: 'label' as const, id: 'account-provider', text: t('signedIn') }] : []),
        { id: 'settings',`, file, 'chevron and provider heading')
    return text
  })

  edit('src/client/AccountMenu.module.css', (text, file) => {
    text = replace(text, ".root[data-inset='true'] { margin-inline: 2px; }\n", '', file, 'root inset')
    text = replace(text, 'width: 100%; height: 44px; gap:', 'width: 100%; height: 36px; gap:', file, 'row height')
    text = replace(text, ".trigger[data-signed-out='false']:not([data-collapsed='true']) { padding: 6px; border-inline: 0; background-clip: border-box; }\n",
      '', file, 'signed-in padding')
    text = replace(text, '.label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.label { flex: 1; min-width: 0; text-align: start; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n'
      + '.chevron { flex: none; margin-inline-start: auto; color: var(--dsw-alias-label-tertiary); }',
      file, 'label and chevron')
    forbid(text, 'data-inset', file, 'root inset')
    forbid(text, "data-signed-out='false'", file, 'signed-in padding')
    return text
  })

  edit('lib/client.js', (text, file) => {
    const primitive = ['_deepseek_ai_dsh_client_ui_primitives_client', '_deepseek_ai_dsh_client_ui_primitives']
      .find(name => text.includes(`${name}.IconEllipsisOutlineMedium`))
    if (!primitive) throw new Error(`${file}: account launcher primitive import anchor is missing`)
    const module = text.match(/var AccountMenu_module_css_default=\{[^}]*"label":`([^`]+)`/)
    if (!module) throw new Error(`${file}: account launcher CSS module anchor is missing`)
    const prefix = module[1].slice(0, -'_label'.length)

    text = replace(text, `"avatar":\`${prefix}_avatar\`,"label":`,
      `"avatar":\`${prefix}_avatar\`,"chevron":\`${prefix}_chevron\`,"label":`, file, 'CSS module chevron')
    text = replace(text, 'className:AccountMenu_module_css_default.root,"data-inset":signedIn&&wide,children:',
      'className:AccountMenu_module_css_default.root,children:', file, 'root inset')
    text = replace(text, '"data-signed-out":!signedIn,"aria-label":t(`menu`),"aria-haspopup"',
      '"data-signed-out":!signedIn,"aria-label":signedIn&&label?label+`, `+t(`menu`):t(`menu`),"aria-haspopup"',
      file, 'accessible label')
    text = replace(text, 'wide&&(0,react_jsx_runtime.jsx)(`span`,{className:AccountMenu_module_css_default.label,children:signedIn?label:t(`more`)})]}),items:[{id:`settings`',
      'wide&&(0,react_jsx_runtime.jsx)(`span`,{className:AccountMenu_module_css_default.label,children:signedIn?label:t(`more`)}),'
      + `wide&&signedIn&&(0,react_jsx_runtime.jsx)(${primitive}.IconChevronRightOutlineMedium,{size:14,className:AccountMenu_module_css_default.chevron})]}),`
      + 'items:[...signedIn?[{type:`label`,id:`account-provider`,text:t(`signedIn`)}]:[],{id:`settings`',
      file, 'chevron and provider heading')
    text = replace(text, `${prefix}_root[data-inset=true]{margin-inline:2px}`, '', file, 'bundled root inset')
    text = replace(text, `${prefix}_trigger{user-select:none;width:100%;height:44px;`,
      `${prefix}_trigger{user-select:none;width:100%;height:36px;`, file, 'bundled row height')
    text = replace(text, `${prefix}_trigger[data-signed-out=false]:not([data-collapsed=true]){background-clip:border-box;border-inline:0;padding:6px}`,
      '', file, 'bundled signed-in padding')
    text = replace(text, `${prefix}_label{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}`,
      `${prefix}_label{flex:1;min-width:0;text-align:start;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}`
      + `.${prefix}_chevron{flex:none;margin-inline-start:auto;color:var(--dsw-alias-label-tertiary)}`,
      file, 'bundled label and chevron')
    forbid(text, `${prefix}_root[data-inset=true]`, file, 'bundled root inset')
    forbid(text, `${prefix}_trigger[data-signed-out=false]`, file, 'bundled signed-in padding')
    for (const [before, after] of localizedAccount) text = replace(text, `\`${before}\``, `\`${after}\``, file, `locale ${before}`)
    return text
  })

  edit('src/client/locales.ts', (text, file) => {
    for (const [before, after] of localizedAccount) text = replace(text, `'${before}'`, `'${after}'`, file, `locale ${before}`)
    return text
  })
  edit('lib/types/client/locales.d.ts', (text, file) =>
    replace(text, "signedIn: 'Signed in to DeepSeek'", "signedIn: 'DeepSeek account'", file, 'locale Signed in to DeepSeek'))

  commitRuntimeUpdates(updates)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtimeRoot = resolve(process.argv[2] ?? 'runtime')
  patchAccountLauncher(runtimeRoot)
  console.log(`Patched account launcher in ${runtimeRoot}`)
}
