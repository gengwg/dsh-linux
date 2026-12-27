import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { patchAccountLauncher } from '../../scripts/patch-account-launcher.mjs'

const repo = resolve(import.meta.dirname, '../..')
const relativeFiles = [
  'src/client/AccountMenu.tsx',
  'src/client/AccountMenu.module.css',
  'src/client/locales.ts',
  'lib/client.js',
  'lib/types/client/locales.d.ts',
]

const localized = {
  'Signed in to DeepSeek': 'DeepSeek account',
  '已登录 DeepSeek': 'DeepSeek 账号',
  'DeepSeek にログイン済み': 'DeepSeek アカウント',
  'Iniciado sesión en DeepSeek': 'Cuenta de DeepSeek',
  'Connecté à DeepSeek': 'Compte DeepSeek',
  'Angemeldet bei DeepSeek': 'DeepSeek-Konto',
  'Выполнен вход в DeepSeek': 'Аккаунт DeepSeek',
  'Conectado em DeepSeek': 'Conta DeepSeek',
}

const pristineComponent = `import { Toast, Menu, IconEllipsisOutlineMedium } from 'primitives'
const profile = account.details?.profile
const label = profile === undefined ? null : profile.status === 'ready'
  ? profile.value.name ?? profile.value.contact ?? t('signedIn') : t('signedIn')
return <div className={css.root} data-inset={signedIn && wide}>
  <button data-signed-out={!signedIn} aria-label={t('menu')} aria-haspopup="menu">
        {wide && <span className={css.label}>{signedIn ? label : t('more')}</span>}
      </button>}
      items={[
        { id: 'settings',`

const pristineStyles = `.root { position: relative; flex: 1; min-width: 0; }
.root[data-inset='true'] { margin-inline: 2px; }
.trigger { user-select: none; display: flex; align-items: center; width: 100%; height: 44px; gap: 8px; }
.trigger[data-signed-out='false']:not([data-collapsed='true']) { padding: 6px; border-inline: 0; background-clip: border-box; }
.trigger[data-collapsed='true'] { width: 36px; height: 36px; }
.label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

function pristineBundle(suffix) {
  const primitive = `_deepseek_ai_dsh_client_ui_primitives${suffix}`
  return `let ${primitive}=require("primitives");
var AccountMenu_module_css_default={"avatar":\`TEST_avatar\`,"label":\`TEST_label\`};
const icon=${primitive}.IconEllipsisOutlineMedium;
const root={className:AccountMenu_module_css_default.root,"data-inset":signedIn&&wide,children:[]};
const button={"data-signed-out":!signedIn,"aria-label":t(\`menu\`),"aria-haspopup":\`menu\`};
const label=wide&&(0,react_jsx_runtime.jsx)(\`span\`,{className:AccountMenu_module_css_default.label,children:signedIn?label:t(\`more\`)})]}),items:[{id:\`settings\`];
const css=\`.TEST_root[data-inset=true]{margin-inline:2px}.TEST_trigger{user-select:none;width:100%;height:44px;gap:8px}.TEST_trigger[data-signed-out=false]:not([data-collapsed=true]){background-clip:border-box;border-inline:0;padding:6px}.TEST_trigger[data-collapsed=true]{height:36px}.TEST_label{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}\`;
const en={loginDescription:\`Use your DeepSeek account or add a key\`,signedIn:\`Signed in to DeepSeek\`};
${Object.keys(localized).slice(1).map(value => `const locale={signedIn:\`${value}\`};`).join('\n')}`
}

function stage(t, primitiveSuffix = '') {
  const temporary = mkdtempSync(join(tmpdir(), 'account-launcher-'))
  t.after(() => { rmSync(temporary, { recursive: true, force: true }) })
  const runtime = join(temporary, 'runtime')
  const target = join(runtime, 'node_modules/@deepseek-ai/dsh-client-ui-settings-account')
  const fixtures = {
    'src/client/AccountMenu.tsx': pristineComponent,
    'src/client/AccountMenu.module.css': pristineStyles,
    'src/client/locales.ts': `const en={loginDescription:'Use your DeepSeek account or add a key',signedIn:'Signed in to DeepSeek'};\n`
      + Object.keys(localized).slice(1).map(value => `const locale={signedIn:'${value}'};`).join('\n'),
    'lib/client.js': pristineBundle(primitiveSuffix),
    'lib/types/client/locales.d.ts': 'readonly loginDescription: "Use your DeepSeek account or add a key";\nreadonly signedIn: \'Signed in to DeepSeek\';',
  }
  for (const [file, contents] of Object.entries(fixtures)) {
    const destination = join(target, file)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, contents)
  }
  assert.ok(fixtures['src/client/AccountMenu.tsx'].includes('data-inset={signedIn && wide}'))
  assert.ok(fixtures['lib/client.js'].includes('signedIn:`Signed in to DeepSeek`'))
  return { runtime, target }
}

const read = (root, file) => readFileSync(join(root, file), 'utf8')

for (const suffix of ['', '_client']) {
  test(`patch emits the quiet launcher in source and browser output (primitive${suffix || ' root'})`, (t) => {
    const { runtime, target } = stage(t, suffix)
    patchAccountLauncher(runtime)

    const component = read(target, 'src/client/AccountMenu.tsx')
    assert.match(component, /profile === undefined \? null/)
    assert.match(component, /profile\.value\.name \?\? profile\.value\.contact \?\? t\('signedIn'\)/)
    assert.match(component, /wide && signedIn && <IconChevronRightOutlineMedium/)
    assert.match(component, /wide && <span className=\{css\.label\}>\{signedIn \? label : t\('more'\)\}/)
    assert.match(component, /\.\.\.\(signedIn \? \[\{ type: 'label' as const, id: 'account-provider', text: t\('signedIn'\) \}\] : \[\]\)/)
    assert.ok(component.includes("aria-label={signedIn && label ? `${label}, ${t('menu')}` : t('menu')}"))
    assert.doesNotMatch(component, /data-inset/)

    const styles = read(target, 'src/client/AccountMenu.module.css')
    assert.match(styles, /height: 36px;/)
    assert.match(styles, /\.label \{ flex: 1; min-width: 0; text-align: start; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
    assert.match(styles, /\.chevron \{ flex: none; margin-inline-start: auto; color: var\(--dsw-alias-label-tertiary\); \}/)
    assert.doesNotMatch(styles, /data-inset|data-signed-out='false'/)

    const sourceLocales = read(target, 'src/client/locales.ts')
    for (const [before, after] of Object.entries(localized)) {
      assert.ok(!sourceLocales.includes(before), `source locales retain ${before}`)
      assert.ok(sourceLocales.includes(after), `source locales lack ${after}`)
    }
    const declarations = read(target, 'lib/types/client/locales.d.ts')
    assert.ok(!declarations.includes('Signed in to DeepSeek'))
    assert.ok(declarations.includes('readonly signedIn: \'DeepSeek account\';'))

    const bundle = read(target, 'lib/client.js')
    assert.ok(bundle.includes(`_deepseek_ai_dsh_client_ui_primitives${suffix}.IconChevronRightOutlineMedium`))
    assert.ok(bundle.includes('wide&&signedIn&&'))
    assert.ok(bundle.includes('type:`label`,id:`account-provider`,text:t(`signedIn`)'))
    assert.ok(bundle.includes('"aria-label":signedIn&&label?label+`, `+t(`menu`):t(`menu`)'))
    assert.ok(bundle.includes('height:36px'))
    assert.ok(bundle.includes('flex:1'))
    assert.ok(bundle.includes('margin-inline-start:auto'))
    assert.ok(!bundle.includes('data-inset'))
    for (const [before, after] of Object.entries(localized)) {
      assert.ok(!bundle.includes(before), `bundle retains ${before}`)
      assert.ok(bundle.includes(after), `bundle lacks ${after}`)
    }
  })
}

test('patch is idempotent across source and browser output', (t) => {
  const { runtime, target } = stage(t)
  patchAccountLauncher(runtime)
  const once = Object.fromEntries(relativeFiles.map(file => [file, read(target, file)]))
  patchAccountLauncher(runtime)
  const twice = Object.fromEntries(relativeFiles.map(file => [file, read(target, file)]))
  assert.deepEqual(twice, once)
})

test('patch rejects an upstream source it no longer recognizes', (t) => {
  const { runtime, target } = stage(t)
  const component = join(target, 'src/client/AccountMenu.tsx')
  writeFileSync(component, readFileSync(component, 'utf8').replace('Toast, Menu,', 'Toast,  Menu,'))
  assert.throws(() => patchAccountLauncher(runtime), /launcher icon import/)
})

test('patch does not mistake unrelated account copy for an applied locale', (t) => {
  const { runtime, target } = stage(t)
  for (const file of ['src/client/locales.ts', 'lib/client.js', 'lib/types/client/locales.d.ts']) {
    const path = join(target, file)
    writeFileSync(path, readFileSync(path, 'utf8').replace('Signed in to DeepSeek', 'Signed in DeepSeek'))
  }
  assert.throws(() => patchAccountLauncher(runtime), /locale Signed in to DeepSeek/)
})

test('patch rejects a changed inset despite the existing collapsed row height', (t) => {
  const { runtime, target } = stage(t)
  for (const [file, before] of [
    ['src/client/AccountMenu.module.css', ".root[data-inset='true'] { margin-inline: 2px; }"],
    ['lib/client.js', '.TEST_root[data-inset=true]{margin-inline:2px}'],
  ]) {
    const path = join(target, file)
    writeFileSync(path, readFileSync(path, 'utf8').replace(before, before.replace('2px', '4px')))
  }
  assert.throws(() => patchAccountLauncher(runtime), /root inset/)
})

test('development install patches only after its runtime install finishes', (t) => {
  const temporary = mkdtempSync(join(tmpdir(), 'account-install-'))
  t.after(() => { rmSync(temporary, { recursive: true, force: true }) })
  mkdirSync(join(temporary, 'scripts'), { recursive: true })
  mkdirSync(join(temporary, 'runtime/node_modules'), { recursive: true })
  copyFileSync(join(repo, 'scripts/dev-install.sh'), join(temporary, 'scripts/dev-install.sh'))
  const bin = join(temporary, 'bin')
  mkdirSync(bin)
  const log = join(temporary, 'commands.log')
  for (const command of ['node', 'npm', 'rm', 'cp']) {
    const path = join(bin, command)
    writeFileSync(path, `#!/bin/sh\nprintf '${command}' >> ${log}\nprintf ' %s' "$@" >> ${log}\nprintf '\\n' >> ${log}\n`)
    chmodSync(path, 0o755)
  }
  const result = spawnSync('/bin/sh', ['scripts/dev-install.sh'], {
    cwd: temporary, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    'rm -rf node_modules/dsh-linux-bundle node_modules/dsh-linux-plugins node_modules/dsh-history-nav node_modules/dsh-session-nav node_modules/dsh-dialog-drag',
    'npm install --install-links --ignore-scripts --no-audit --no-fund --loglevel=error',
    'node bundle/scripts/gen-presets.mjs runtime bundle/generated/presets.patch.yml',
    'cp bundle/generated/presets.patch.yml runtime/node_modules/dsh-linux-bundle/generated/presets.patch.yml',
    'node scripts/patch-account-launcher.mjs runtime',
    'node scripts/patch-session-title.mjs runtime',
    'node scripts/patch-workspace-activity-order.mjs runtime',
    'node scripts/patch-session-workspace-move.mjs runtime',
    'node scripts/patch-workspace-folded-pending.mjs runtime',
    'node scripts/patch-model-failover.mjs runtime',
    'node scripts/patch-provider-error-classification.mjs runtime',
    'node scripts/patch-settings-expressions.mjs runtime',
    'node scripts/patch-openrouter-models.mjs runtime',
    'node scripts/patch-worktree-base.mjs runtime',
    'node scripts/patch-linux-shortcuts.mjs runtime',
  ])
})

test('upgrade verifies registry signatures before applying the account patch', () => {
  const upgrade = readFileSync(join(repo, 'pipeline/upgrade.mjs'), 'utf8')
  const signatures = upgrade.indexOf("check('npm registry signatures'")
  const patch = upgrade.indexOf("join(work, 'scripts/patch-account-launcher.mjs')")
  assert.ok(signatures >= 0, 'registry signature check is missing')
  assert.ok(patch > signatures, 'account patch must run after registry signature verification')
  const install = upgrade.indexOf("const s = npm(['install'")
  assert.ok(install >= 0 && patch > install, 'account patch must run after the refreshed runtime install')
  const applyInstall = upgrade.lastIndexOf("scripts/dev-install.sh")
  assert.ok(applyInstall > signatures, '--apply must synchronize the checkout through the development installer')
  const titlePatch = upgrade.indexOf("join(work, 'scripts/patch-session-title.mjs')")
  assert.ok(titlePatch > signatures, 'session-title patch must run after registry signature verification')
  assert.ok(titlePatch > install, 'session-title patch must run after the refreshed runtime install')
  assert.match(upgrade, /installed dsh \$\{installed\}/, '--apply must verify the installed runtime version')
})
