// Package DSH for Linux as a .deb (Ubuntu first). The app code goes in the
// asar; the dsh runtime, the pinned Node and Engram ship unpacked as resources
// because the dsh host runs them as ordinary files outside Electron.
const { execFileSync } = require('node:child_process')
const { cpSync, existsSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const arch = process.env.DSH_LINUX_ARCH ?? 'x64'
const vendor = join(root, 'vendor', arch)
const base = require('./package.json').version

// Each build gets its own package version: apt skips a .deb whose version is
// already installed, and `dpkg -s dsh-linux` then names the build. "+" sorts
// after the plain version in dpkg, and the UTC time keeps later builds newer.
// The pipeline builds from a copy without .git; git must not find another repo above it.
function buildVersion() {
  const stamp = `${base}+${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`
  if (!existsSync(join(root, '.git'))) return stamp
  try {
    const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return `${stamp}.g${git('rev-parse', '--short=7', 'HEAD')}${git('status', '--porcelain') ? '.dirty' : ''}`
  } catch { return stamp }
}

module.exports = {
  appId: 'io.github.gengwg.dsh-linux',
  // No spaces: the install dir is /opt/<productName>, and Chromium's SUID
  // sandbox helper cannot be launched from a path containing spaces.
  productName: 'dsh-linux',
  executableName: 'dsh-linux',
  copyright: 'MIT licensed. Not affiliated with DeepSeek.',
  directories: { output: join(root, 'dist'), buildResources: join(root, 'packaging') },
  files: ['src/**', 'ui/**', 'package.json'],
  extraMetadata: { version: buildVersion() },
  // The file name keeps the plain version, so install commands and scripts stay the same.
  artifactName: `\${productName}_${base}_\${arch}.\${ext}`,
  asar: true,
  // The app never needs Electron to act as plain Node (the dsh host runs on
  // the bundled Node), so remove the ways to make it do so.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  extraResources: [
    { from: join(root, 'runtime'), to: 'runtime', filter: ['package.json', 'package-lock.json'] },
    { from: join(vendor, 'node/bin/node'), to: 'node/bin/node' },
    { from: join(vendor, 'node/LICENSE'), to: 'node/LICENSE' },
    { from: join(vendor, 'engram/engram'), to: 'engram/engram' },
    { from: join(vendor, 'mcp-grafana'), to: 'mcp-grafana', filter: ['mcp-grafana', 'LICENSE'] },
    { from: join(vendor, 'pnpm'), to: 'pnpm', filter: ['**/*', '!.sha256', '!CHANGELOG.md'] },
    { from: join(vendor, 'bin/pnpm'), to: 'bin/pnpm' },
    { from: join(root, 'packaging/icons/512x512.png'), to: 'icon.png' },
    { from: join(root, 'packaging/sources.json'), to: 'sources.json' },
    { from: join(root, 'LICENSE'), to: 'LICENSE.dsh-linux' },
  ],
  // electron-builder never copies node_modules through extraResources, so the
  // runtime's dependency tree goes in here, symlinks kept as they are.
  afterPack: async ({ appOutDir }) => {
    const src = join(root, 'runtime/node_modules')
    if (!existsSync(join(src, '@deepseek-ai/dsh/lib/bin.js'))) throw new Error('runtime/node_modules has no dsh; run scripts/dev-install.sh first')
    cpSync(src, join(appOutDir, 'resources/runtime/node_modules'), { recursive: true, verbatimSymlinks: true, dereference: false })
  },
  linux: {
    target: [{ target: 'deb', arch: [arch] }],
    category: 'Development',
    icon: join(root, 'packaging/icons'),
    synopsis: 'Desktop client for DeepSeek Harness (dsh)',
    description: 'The official dsh web app in a desktop window, with curated defaults: Build/Review/Debug modes, shared memory, your CLAUDE.md and skills, connector approvals and keyring-stored keys. Community project, not affiliated with DeepSeek.',
    maintainer: 'gengwg <gengwg@users.noreply.github.com>',
    vendor: 'gengwg',
    desktop: {
      // electron-builder writes the action sections but not the entry's Actions= list.
      entry: { Name: 'DSH for Linux', Comment: 'Coding agent desktop for DeepSeek Harness', Keywords: 'ai;agent;deepseek;dsh;coding;', StartupWMClass: 'DSH for Linux', Actions: 'oncall;' },
      desktopActions: { oncall: { Name: 'Start on-call shift', Exec: '/opt/dsh-linux/dsh-linux --oncall' } },
    },
  },
  deb: {
    // zenity: dsh's native workspace picker on Linux. libsecret-tools:
    // secret-tool for keyring-stored keys. bubblewrap: dsh's command sandbox.
    depends: [
      'libgtk-3-0 | libgtk-3-0t64', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils',
      'libatspi2.0-0 | libatspi2.0-0t64', 'libuuid1', 'libsecret-1-0',
      'libasound2t64 | libasound2', 'libgbm1', 'libdrm2',
      'zenity', 'libsecret-tools', 'bubblewrap', 'git',
    ],
    recommends: ['gnome-keyring'],
    priority: 'optional',
    compression: 'xz',
  },
}
