window.__ModuleLoader__.load({
  id: 'dsh-linux-plugins',
  factory(require) {
    const React = require('react')
    const {
      Button, IconCheckOutlineRegular, IconCopyOutlineRegular, IconUploadOutlineMedium, IconUploadOutlineRegular,
      Modal, Tooltip, writeClipboard,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const NS = 'dshLinuxImport'
    const DOCUMENT_NS = 'dshLinuxDocumentCopy'
    const MARKDOWN_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown'
    const PATH = '/api/dsh-linux-session-import'
    // Upstream hides the copy/rate/read-aloud row under every message but the
    // latest until hover. data-clock marks only that row; its class names are
    // hashed per release. !important outranks upstream's (0,3,0) user-row rule.
    const MESSAGE_ACTIONS_CSS = '[data-clock] { opacity: 1 !important; }'
    const key = (entry) => `${entry.source}\0${entry.id}`

    const en = {
      'action.label': 'Import sessions', 'dialog.title': 'Import sessions from another agent',
      'dialog.description': 'Choose local Claude Code or OpenCode conversations. Sources stay unchanged; imported sessions use your current DSH preset and model.',
      'dialog.cancel': 'Cancel', 'dialog.close': 'Close', 'dialog.import': 'Import selected', 'dialog.importing': 'Importing…',
      'dialog.loading': 'Finding sessions…', 'dialog.empty': 'No importable sessions found.', 'dialog.selected': '{count} selected',
      'dialog.imported': 'Already imported', 'dialog.done': 'Done', 'dialog.retry': 'Back to sessions',
      'result.summary': 'Imported {imported}; recovered {recovered}; already present {duplicates}; failed {failed}.',
      'result.warnings': '{count} import warnings', 'source.claude-code': 'Claude Code', 'source.opencode': 'OpenCode',
    }
    const zh = {
      'action.label': '导入会话', 'dialog.title': '从其他代理导入会话',
      'dialog.description': '选择本地 Claude Code 或 OpenCode 对话。原数据保持不变；导入的会话使用当前 DSH 预设和模型。',
      'dialog.cancel': '取消', 'dialog.close': '关闭', 'dialog.import': '导入选中会话', 'dialog.importing': '正在导入…',
      'dialog.loading': '正在查找会话…', 'dialog.empty': '没有找到可导入的会话。', 'dialog.selected': '已选择 {count} 个',
      'dialog.imported': '已导入', 'dialog.done': '完成', 'dialog.retry': '返回会话列表',
      'result.summary': '已导入 {imported}；已恢复 {recovered}；已存在 {duplicates}；失败 {failed}。',
      'result.warnings': '{count} 个导入警告', 'source.claude-code': 'Claude Code', 'source.opencode': 'OpenCode',
    }
    const documentEn = {
      copy: 'Copy Markdown source', copied: 'Markdown source copied', copyFailed: 'Copy failed',
      incomplete: 'Copy available after the full file loads',
    }
    const documentZh = {
      copy: '复制 Markdown 源文本', copied: '已复制 Markdown 源文本', copyFailed: '复制失败',
      incomplete: '完整文件加载后即可复制',
    }

    function sessionFileOf(address) {
      const prefix = 'dsh-resource://file/session/'
      if (!address.startsWith(prefix)) throw new Error('Markdown copy requires a Session file')
      const remainder = address.slice(prefix.length)
      const separator = remainder.indexOf('/')
      if (separator <= 0 || separator === remainder.length - 1) throw new Error('Markdown copy requires a Session file')
      return {
        sessionId: decodeURIComponent(remainder.slice(0, separator)),
        path: decodeURIComponent(remainder.slice(separator + 1)),
      }
    }

    function createDocumentSourceReader(remote) {
      return async (address, signal) => {
        const file = sessionFileOf(address)
        signal.throwIfAborted()
        const result = await remote.workspaceFiles.readBytes(file.sessionId, file.path, {}, signal)
        signal.throwIfAborted()
        if (!result.ok) throw new Error(result.error.message)
        return new TextDecoder('utf-8', { fatal: true }).decode(result.value.data)
      }
    }

    async function copyDocumentText(content, read, write) {
      if (content.kind !== 'text' || !content.eof) return 'unavailable'
      try {
        const text = await read()
        return await write(text) ? 'copied' : 'copyFailed'
      } catch (error) {
        console.error('Markdown source copy failed', error)
        return 'copyFailed'
      }
    }

    const documentToolStyle = {
      display: 'inline-flex', flex: 'none', alignItems: 'center', justifyContent: 'center',
      width: 28, height: 28, padding: 6, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1,
      background: 'transparent', border: 'none', borderRadius: 'var(--dsw-radius-sm)',
    }
    const documentStatusStyle = {
      position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
      overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0,
    }

    function CopyMarkdownAction({ content, t, useTabInfo, readSource }) {
      const [status, setStatus] = React.useState('copy')
      const pending = React.useRef(false)
      const epoch = React.useRef(0)
      const { tab } = useTabInfo()
      const text = content.kind === 'text' ? content.text : undefined
      const address = tab.contentId
      React.useEffect(() => () => { epoch.current += 1 }, [])
      React.useEffect(() => {
        epoch.current += 1
        pending.current = false
        setStatus('copy')
      }, [text, address])
      React.useEffect(() => {
        if (status !== 'copied') return
        const timer = window.setTimeout(() => { setStatus('copy') }, 1000)
        return () => { window.clearTimeout(timer) }
      }, [status])
      if (content.kind !== 'text') return null
      const label = content.eof ? t(status) : t('incomplete')
      const copy = () => {
        if (pending.current || status === 'copied') return
        const current = epoch.current
        pending.current = true
        void copyDocumentText(content, () => readSource(address, tab.signal), writeClipboard).then((result) => {
          if (current !== epoch.current) return
          pending.current = false
          if (result !== 'unavailable') setStatus(result)
        })
      }
      return h(Tooltip, { label, side: 'bottom', delayMs: 500 },
        h('span', { style: { display: 'inline-flex', alignItems: 'center' } },
          h('button', {
            type: 'button', 'aria-label': label, disabled: !content.eof,
            onClick: content.eof ? copy : undefined,
            style: {
              ...documentToolStyle, color: status === 'copyFailed' ? 'var(--dsw-alias-state-error-primary)' : documentToolStyle.color,
              cursor: content.eof ? 'pointer' : 'default', opacity: content.eof ? 1 : 0.45,
            },
          }, status === 'copied' ? h(IconCheckOutlineRegular, { size: 15 }) : h(IconCopyOutlineRegular, { size: 15 })),
          status === 'copyFailed' ? h('span', { role: 'status', style: documentStatusStyle }, t('copyFailed')) : null))
    }

    function createImportApi(ctx) {
      const request = async (path, options = {}) => {
        const carrier = globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch
        const response = await carrier(new URL(path, document.baseURI).href, options)
        const value = await response.json()
        if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`)
        return value
      }
      return {
        limits: () => request(`${PATH}/limits`),
        list: () => request(PATH),
        refresh: () => ctx.sessions.refresh(),
        async importSessions(selections, signal) {
          try {
            return await request(PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selections }), signal })
          } finally {
            await ctx.sessions.refresh().catch((error) => { ctx.logger.warn('session list refresh after import failed', error) })
          }
        },
      }
    }

    function selectRecent(sessions, imports) {
      const imported = new Set(imports.map(key))
      const counts = new Map()
      const selected = []
      for (const session of sessions) {
        if (imported.has(key(session))) continue
        const count = counts.get(session.source) ?? 0
        if (count >= 10) continue
        counts.set(session.source, count + 1)
        selected.push({ source: session.source, id: session.id })
      }
      return selected
    }

    const styles = {
      list: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 420, overflowY: 'auto', marginTop: 16 },
      row: { display: 'grid', gridTemplateColumns: '20px minmax(0, 1fr)', gap: 10, padding: '10px 8px', borderRadius: 6, alignItems: 'start' },
      title: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      meta: { display: 'block', color: 'var(--dsw-alias-foreground-l3)', fontSize: 12, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      error: { color: 'var(--dsw-alias-state-error-primary)', whiteSpace: 'pre-wrap', marginTop: 12 },
      muted: { color: 'var(--dsw-alias-foreground-l3)', marginTop: 16 },
      toolbar: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 },
    }

    function SessionRow({ session, imported, checked, onToggle }) {
      const date = session.updatedAt ? new Date(session.updatedAt).toLocaleString() : ''
      return h('label', { style: { ...styles.row, opacity: imported ? 0.55 : 1, background: checked ? 'var(--dsw-alias-selection)' : undefined } },
        h('input', { type: 'checkbox', checked, disabled: imported, onChange: () => onToggle(session), 'aria-label': session.title }),
        h('span', null,
          h('span', { style: styles.title, title: session.title }, session.title),
          h('span', { style: styles.meta, title: session.cwd }, `${session.cwd || 'Unknown project'}${date ? ` · ${date}` : ''}`),
          imported ? h('span', { style: styles.meta }, 'Already imported') : null))
    }

    function ImportDialog({ api, onClose, t }) {
      const [loading, setLoading] = React.useState(true)
      const [sessions, setSessions] = React.useState([])
      const [imports, setImports] = React.useState([])
      const [errors, setErrors] = React.useState([])
      const [selected, setSelected] = React.useState([])
      const [running, setRunning] = React.useState(false)
      const [result, setResult] = React.useState(undefined)
      const [failure, setFailure] = React.useState('')
      const request = React.useRef()
      React.useEffect(() => {
        let disposed = false
        let timer
        let wasActive = false
        const load = async () => {
          try {
            const data = await api.list()
            if (disposed) return
            setSessions(data.sessions)
            setImports(data.imports)
            setErrors(data.errors)
            setSelected((current) => current.length ? current.filter((choice) => data.sessions.some((s) => key(s) === key(choice))) : selectRecent(data.sessions, data.imports))
            if (data.active) {
              wasActive = true
              timer = setTimeout(load, 1000)
            } else if (wasActive) {
              wasActive = false
              await api.refresh()
            }
          } catch (error) { if (!disposed) setFailure(error.message) }
          finally { if (!disposed) setLoading(false) }
        }
        void load()
        return () => { disposed = true; clearTimeout(timer); request.current?.abort() }
      }, [])
      const close = () => { request.current?.abort(); onClose() }
      const toggle = (session) => {
        const id = key(session)
        setSelected((current) => current.some((choice) => key(choice) === id) ? current.filter((choice) => key(choice) !== id) : [...current, { source: session.source, id: session.id }])
      }
      const submit = async () => {
        const controller = new AbortController()
        request.current = controller
        setRunning(true); setFailure('')
        try { setResult(await api.importSessions(selected, controller.signal)) }
        catch (error) { if (!controller.signal.aborted) setFailure(error.message) }
        finally { setRunning(false) }
      }
      if (result) {
        const failed = result.failed ?? []
        return h(Modal, { open: true, onClose: close, closeLabel: t('dialog.close'), title: t('dialog.title'), footer: h(Button, { variant: 'primary', onClick: close }, t('dialog.done')) },
          h('div', { role: 'status' },
            h('p', null, t('result.summary', { imported: result.imported.length, recovered: result.recovered.length, duplicates: result.duplicates.length, failed: failed.length })),
            result.warnings.length ? h('p', null, t('result.warnings', { count: result.warnings.length })) : null,
            failed.map((entry) => h('p', { key: key(entry), style: styles.error }, `${entry.id}: ${entry.error}`))))
      }
      const imported = new Set(imports.map(key))
      return h(Modal, {
        open: true, onClose: close, closeLabel: t('dialog.close'), title: t('dialog.title'), description: t('dialog.description'),
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', onClick: close }, t('dialog.cancel')),
          h(Button, { variant: 'primary', disabled: running || selected.length === 0, onClick: running ? undefined : submit }, running ? t('dialog.importing') : t('dialog.import'))),
      },
      loading ? h('p', { style: styles.muted }, t('dialog.loading')) : null,
      failure ? h('p', { role: 'alert', style: styles.error }, failure) : null,
      errors.map((entry) => h('p', { key: entry.source, style: styles.error }, `${entry.source}: ${entry.error}`)),
      !loading && sessions.length === 0 ? h('p', { style: styles.muted }, t('dialog.empty')) : null,
      h('div', { style: styles.toolbar }, h('span', null, t('dialog.selected', { count: selected.length }))),
      h('div', { style: styles.list }, sessions.map((session) => h(SessionRow, {
        key: key(session), session,
        imported: imported.has(key(session)),
        checked: selected.some((choice) => key(choice) === key(session)), onToggle: toggle,
      }))))
    }

    function ImportSessionsAction(props) {
      const { children, wide, t, api } = props
      const [allowed, setAllowed] = React.useState(false)
      const [open, setOpen] = React.useState(false)
      React.useEffect(() => {
        let active = true
        api.limits().then(() => { if (active) setAllowed(true) }).catch(() => {})
        const listener = () => setOpen(true)
        window.addEventListener('dsh-linux:import-sessions', listener)
        return () => { active = false; window.removeEventListener('dsh-linux:import-sessions', listener) }
      }, [])
      if (!allowed) return children
      return h(React.Fragment, null,
        children,
        h(Tooltip, { label: t('action.label'), delayMs: 500, side: wide ? 'bottom' : 'right' },
          h('button', { type: 'button', 'aria-label': t('action.label'), onClick: () => setOpen(true), style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } },
            wide ? h(IconUploadOutlineMedium, { size: 14 }) : h(IconUploadOutlineRegular, { size: 18 }))),
        open ? h(ImportDialog, { api, t, onClose: () => setOpen(false) }) : null)
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'remote', 'remote.workspaceFiles'],
      apply(ctx) {
        const api = createImportApi(ctx)
        const readSource = createDocumentSourceReader(ctx.remote)
        ctx.locale.register(NS, { en, zh })
        ctx.locale.register(DOCUMENT_NS, { en: documentEn, zh: documentZh })
        const disposeImport = ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
          name: 'sidebar.session.action', id: 'dsh-linux-agent-session-import', locale: NS, inject: () => ({ api }),
        }, ImportSessionsAction))
        const disposeDocumentCopy = ctx.slots.inject('sidebar.right.tab.document.action', () => ctx.slots.register({
          name: 'sidebar.right.tab.document.action', key: MARKDOWN_BODY_ID, locale: DOCUMENT_NS, inject: () => ({ readSource }),
        }, CopyMarkdownAction))
        const messageActions = document.createElement('style')
        messageActions.dataset.dshLinux = 'message-actions'
        messageActions.textContent = MESSAGE_ACTIONS_CSS
        document.head.append(messageActions)
        return () => { messageActions.remove(); disposeDocumentCopy(); disposeImport() }
      },
      _messageActionsCss: MESSAGE_ACTIONS_CSS,
      _createImportApi: createImportApi,
      _selectRecent: selectRecent,
      _copyDocumentText: copyDocumentText,
      _createDocumentSourceReader: createDocumentSourceReader,
    }
  },
})
