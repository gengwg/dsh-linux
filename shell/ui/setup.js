// First-run page logic. Key detection mirrors the main process (which decides);
// this only gives feedback while typing.
const $ = (id) => document.getElementById(id)
const PREFIXES = [['sk-or-', 'OpenRouter'], ['sk-ant-', 'Anthropic'], ['sk-proj-', 'OpenAI'], ['sk-svcacct-', 'OpenAI'], ['sk-admin-', 'OpenAI'], ['sk-', 'DeepSeek']]

function detect(key) {
  const k = key.trim()
  if (!/^sk-[A-Za-z0-9_-]{8,}$/.test(k)) return undefined
  return PREFIXES.find(([p]) => k.startsWith(p))[1]
}

function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (cls) node.className = cls
  return node
}

function chosenImports() {
  return [...document.querySelectorAll('#mcp input:checked')].map((i) => ({ name: i.dataset.name, ...(i.dataset.cwd ? { cwd: i.dataset.cwd } : {}) }))
}

function chosenSessions() {
  return [...document.querySelectorAll('#session-sources input:checked')].map((i) => ({ source: i.dataset.source, id: i.dataset.id }))
}

function updateSessionCount() {
  const count = chosenSessions().length
  $('session-count').textContent = `${count} session${count === 1 ? '' : 's'} selected`
}

function updateGitlabTransport() {
  const glab = $('gitlab-transport').value === 'glab'
  $('gitlab-token-label').hidden = glab
  $('gitlab').hidden = glab
  $('gitlab-glab-hint').hidden = !glab
}

async function submit(choice) {
  $('error').textContent = ''
  for (const b of document.querySelectorAll('button')) b.disabled = true
  try {
    const gitlabTransport = $('gitlab-transport').value
    await window.dshSetup.apply({ ...choice, mcpImports: chosenImports(), sessionImports: chosenSessions(), copyLegacy: $('copy-legacy').checked, githubToken: $('github').value, gitlabTransport, gitlabToken: gitlabTransport === 'glab' ? '' : $('gitlab').value, grafanaUrl: $('grafana-url').value, grafanaToken: $('grafana').value })
  } catch (error) {
    $('error').textContent = String(error.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    for (const b of document.querySelectorAll('button')) b.disabled = false
    refreshStart()
  }
}

async function init() {
  const s = await window.dshSetup.state()
  if (s.setupDone) {
    $('title').textContent = 'Keys and connectors'
    $('skip').textContent = 'Save'
  }
  $('store').textContent = s.keyring
    ? 'Saved in your system keyring, never in a config file.'
    : 'No system keyring found: the key is saved in ~/.dsh/.credentials.yaml, readable only by you.'

  const found = $('found')
  const add = (what, where) => { const li = el('li'); li.append(el('span', what), el('span', where, 'src')); found.append(li) }
  if (s.claudeMd) add('Global instructions', '~/.claude/CLAUDE.md')
  if (s.agentsMd) add('Global instructions', '~/.dsh/AGENTS.md')
  if (s.skills) add(`${s.skills} ${s.skills === 1 ? 'skill' : 'skills'}`, '~/.claude/skills, ~/.agents/skills')
  add('Project instructions', 'AGENTS.md, CLAUDE.md in each repo')
  add('Shared memory', '~/.engram (also usable from opencode and Claude Code)')

  const usable = s.mcpServers.filter((m) => !m.unsupported)
  if (usable.length) {
    $('mcp-block').hidden = false
    for (const m of usable) {
      const li = el('li')
      const label = el('label', undefined, 'check')
      const box = el('input')
      box.type = 'checkbox'
      box.dataset.name = m.name
      box.dataset.cwd = m.cwd ?? ''
      box.checked = s.mcpImports.some((saved) => saved.name === m.name && (saved.cwd ?? '') === (m.cwd ?? ''))
      label.append(box, el('span', m.name), el('span', m.cwd ? `${m.source} (${m.cwd})` : m.source, 'src'))
      li.append(label)
      $('mcp').append(li)
    }
  }
  if (!s.setupDone && s.sessionSources?.length) {
    $('session-import').hidden = false
    $('session-errors').textContent = (s.sessionErrors ?? []).map((entry) => `${entry.source}: ${entry.error}`).join('\n')
    for (const group of s.sessionSources) {
      $('session-sources').append(el('h3', group.label))
      const list = el('ul', undefined, 'session-list')
      for (const session of group.sessions) {
        const li = el('li')
        const label = el('label', undefined, 'check')
        const box = el('input')
        box.type = 'checkbox'
        box.checked = session.selected
        box.dataset.source = session.source
        box.dataset.id = session.id
        box.addEventListener('change', updateSessionCount)
        label.append(box, el('span', session.title))
        li.append(label, el('span', session.cwd ?? 'Unknown project', 'src'))
        list.append(li)
      }
      $('session-sources').append(list)
    }
    updateSessionCount()
  }
  if (s.legacyKeys) {
    $('legacy').hidden = false
    $('legacy-text').textContent = `Copy ${s.legacyKeys} saved key${s.legacyKeys > 1 ? 's' : ''} from ~/.dsh/.credentials.yaml into the keyring`
  } else {
    $('copy-legacy').checked = false
  }
  $('grafana-url').value = s.grafanaUrl ?? ''
  $('gitlab-transport').value = s.gitlabTransport === 'glab' ? 'glab' : 'remote'
  updateGitlabTransport()
  if (s.connectors.includes('grafana')) $('grafana').placeholder = 'Connected. Paste a new token to replace it.'
  savedProviders = s.savedProviders ?? []
  refreshStart()
  if (s.ollamaModels.length) {
    $('ollama').hidden = false
    for (const name of s.ollamaModels) $('ollama-model').append(el('option', name))
  }
}

$('gitlab-transport').addEventListener('change', updateGitlabTransport)

$('key').addEventListener('input', () => {
  const provider = detect($('key').value)
  $('detected').textContent = provider ? `${provider} key` : 'The provider is detected from the key.'
  refreshStart()
})
$('key').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('start').disabled) $('start').click() })
let savedProviders = []
const NAMES = { deepseek: 'DeepSeek', openai: 'OpenAI', openrouter: 'OpenRouter', anthropic: 'Anthropic' }
function refreshStart() {
  const typed = detect($('key').value)
  const canUseSaved = !$('key').value.trim() && savedProviders.length > 0
  $('start').disabled = !typed && !canUseSaved
  $('start').textContent = canUseSaved ? `Start with your saved ${savedProviders.map((p) => NAMES[p]).join(' and ')} key${savedProviders.length > 1 ? 's' : ''}` : 'Start'
}
$('start').addEventListener('click', () => submit($('key').value.trim() ? { kind: 'key', key: $('key').value } : { kind: 'saved' }))
$('use-ollama').addEventListener('click', () => submit({ kind: 'ollama', model: $('ollama-model').value }))
$('skip').addEventListener('click', () => submit({ kind: 'skip' }))
for (const a of document.querySelectorAll('a[data-url]')) {
  a.addEventListener('click', (e) => { e.preventDefault(); window.dshSetup.openExternal(a.dataset.url) })
}
init().catch((error) => { $('error').textContent = String(error.message ?? error) })
