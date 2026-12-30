window.__ModuleLoader__.load({
  id: 'dsh-linux-plugins',
  factory(require) {
    const React = require('react')
    const {
      Button, IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconCopyOutlineRegular,
      IconUploadOutlineMedium, IconUploadOutlineRegular, IconWarningOutlineRegular, Modal, Switch, Tag, Toast, Tooltip, writeClipboard,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const NS = 'dshLinuxImport'
    const COMPACTION_NS = 'dshLinuxCompaction'
    const COMPACTION_LIMITS = { maxPercent: 100, maxHeadroomTokens: 1_000_000 }
    const COMPACTION_PATH = '/api/dsh-linux-settings/compaction'
    const PROMPT_NS = 'dshLinuxPromptSuggestion'
    const PROMPT_SUGGESTION_SETTINGS_PATH = '/api/dsh-linux-settings/prompt-suggestion'
    const PROMPT_SUGGESTION_PATH = '/api/dsh-linux-prompt-suggestion'
    const PROMPT_SUGGESTION_SETTLE_MS = 350
    const DOCUMENT_NS = 'dshLinuxDocumentCopy'
    const RECAP_NS = 'dshLinuxRecap'
    const RECAP_PATH = '/api/dsh-linux-recap'
    const MARKDOWN_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown'
    const MODEL_FAVORITES_NS = 'dshLinuxModelFavorites'
    const MODEL_FAVORITES_PATH = '/api/dsh-linux-settings/model-favorites'
    const MODEL_FAVORITES_PANE_KEY = 'dsh-linux-model-favorites'
    const SKIPPED_PLUGINS_NS = 'dshLinuxSkippedPlugins'
    const SKIPPED_PLUGINS_PATH = '/api/dsh-linux-skipped-plugins'
    const APPROVAL_SESSION_NS = 'dshLinuxApprovalSession'
    const APPROVAL_SESSION_PATH = '/api/dsh-linux-session-allow'
    const TYPE_TO_FOCUS_SETTINGS_PATH = '/api/dsh-linux-settings/type-to-focus'
    // Mirrors MODEL_FAVORITE_LIMIT in settings.cjs; the Host remains authoritative.
    const MODEL_FAVORITE_LIMIT = 50
    const PATH = '/api/dsh-linux-session-import'
    // Upstream hides the copy/rate/read-aloud row under every message but the
    // latest until hover. data-clock marks only that row; its class names are
    // hashed per release. !important outranks upstream's (0,3,0) user-row rule.
    const MESSAGE_ACTIONS_CSS = '[data-clock] { opacity: 1 !important; } .dsh-linux-prompt-suggestion-key { margin-left: 8px; padding: 0 6px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.4)); font-size: 11px; opacity: 0.8; }'
    const MODEL_FAVORITES_CSS = `
.dsh-linux-fav-label { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; vertical-align: baseline; white-space: nowrap; }
.dsh-linux-fav-marker { flex: none; font-weight: 600; }
.dsh-linux-fav-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dsh-linux-fav-badge { flex: none; }
.dsh-linux-fav-summary { display: flex; align-items: center; gap: 6px; box-sizing: border-box; width: 100%; height: 34px; padding: 0 8px; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 13px; font-weight: 400; line-height: 20px; text-align: start; cursor: pointer; }
.dsh-linux-fav-summary:disabled { opacity: 0.5; cursor: default; }
.dsh-linux-fav-summary:focus-visible { outline: none; background: var(--dsw-alias-interactive-bg-hover); }
.dsh-linux-fav-summary-label { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-linux-fav-summary-state, .dsh-linux-fav-chevron { flex: none; color: var(--dsw-alias-label-tertiary); }
.dsh-linux-fav-chevron { width: 12px; height: 12px; }
.dsh-linux-fav-pane { display: flex; flex-direction: column; min-width: 0; padding: 2px 0; }
.dsh-linux-fav-heading { padding: 6px 8px 2px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.dsh-linux-fav-row { display: flex; align-items: center; gap: 6px; box-sizing: border-box; width: auto; min-width: 100%; min-height: 34px; padding: 5px 7px; border: 0; border-radius: var(--dsw-radius-md); outline: none; background: transparent; color: inherit; font-family: inherit; text-align: left; cursor: pointer; }
.dsh-linux-fav-row:focus-visible, .dsh-linux-fav-row:focus { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-linux-fav-row:disabled { color: var(--dsw-alias-label-dimmed); cursor: default; }
.dsh-linux-fav-row-copy { display: flex; flex: 1; flex-direction: column; min-width: 0; }
.dsh-linux-fav-model { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; white-space: nowrap; }
.dsh-linux-fav-model-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 13px; line-height: 18px; }
.dsh-linux-fav-provider { overflow: hidden; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 14px; text-overflow: ellipsis; white-space: nowrap; }
.dsh-linux-fav-check { display: grid; flex: 0 0 14px; place-items: center; color: var(--dsw-alias-label-primary); }
.dsh-linux-fav-check svg { width: 14px; height: 14px; }
.dsh-linux-fav-manage-row { display: flex; align-items: center; gap: 4px; min-width: 0; }
.dsh-linux-fav-manage-row .dsh-linux-fav-row { flex: 1; min-width: 0; }
.dsh-linux-fav-toggle { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; }
.dsh-linux-fav-toggle[aria-checked="true"] { color: var(--dsw-alias-label-primary); }
.dsh-linux-fav-toggle:disabled { opacity: 0.5; cursor: default; }
.dsh-linux-fav-toggle:focus-visible, .dsh-linux-fav-toggle:focus { outline: none; background: var(--dsw-alias-interactive-bg-hover); }
.dsh-linux-fav-toggle svg { width: 14px; height: 14px; }
.dsh-linux-fav-action { display: flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 8px; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 13px; line-height: 20px; text-align: start; cursor: pointer; }
.dsh-linux-fav-action:focus-visible, .dsh-linux-fav-action:focus { outline: none; background: var(--dsw-alias-interactive-bg-hover); }
.dsh-linux-fav-action:disabled { opacity: 0.5; cursor: default; }
.dsh-linux-fav-hint, .dsh-linux-fav-status { padding: 4px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dsh-linux-fav-error { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; margin-bottom: 3px; padding: 6px 7px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-interactive-bg-hover-danger); color: var(--dsw-alias-state-error-primary); font-size: 11px; line-height: 16px; }
.dsh-linux-fav-warning { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; margin-bottom: 3px; padding: 6px 7px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-state-warn-label); font-size: 11px; line-height: 16px; }
.dsh-linux-fav-retry { flex: 0 0 auto; padding: 0; border: none; background: transparent; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
@media (hover: hover) {
  .dsh-linux-fav-summary:not(:disabled):hover,
  .dsh-linux-fav-row:not(:disabled):hover,
  .dsh-linux-fav-toggle:not(:disabled):hover,
  .dsh-linux-fav-action:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
}`
    const key = (entry) => `${entry.source}\0${entry.id}`
    const fetchDsh = (path, options = {}) => {
      const carrier = globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch
      return carrier(new URL(path, document.baseURI).href, options)
    }
    // Typing outside a text field moves focus to the end of the message box,
    // as in other agent apps. This lives in the page rather than the Electron
    // shell so the official desktop app gets it too; the shell's
    // window.__dshLinuxTypeToFocus still switches it off for the DSH menu and
    // tray. Typing starts off until the host route returns the stored setting,
    // which defaults to true. A paste has no input-method problem, so Ctrl+V
    // and Ctrl+Shift+V still reach the message box with type-to-focus off; the
    // handler does not preventDefault, so dsh's own paste handling runs once
    // after focus moves.
    const createTypeToFocusHandler = ({ win = window, doc = document, selection = () => globalThis.getSelection?.() } = {}) => {
      let enabled = true
      const only = (event, code, shift) => event.ctrlKey && event.shiftKey === shift && !event.altKey && !event.metaKey && event.code === code
      const inDialog = (el) => el instanceof Element && !!el.closest('[role=dialog],[role=menu],[role=listbox]')
      const typing = (el) => el instanceof Element && (el.isContentEditable || !!el.closest('input,textarea,select'))
      const handle = (event) => {
        if (event.defaultPrevented) return
        const paste = only(event, 'KeyV', false) || only(event, 'KeyV', true)
        if (!paste) {
          const typeToFocus = typeof win.__dshLinuxTypeToFocus === 'boolean'
            ? win.__dshLinuxTypeToFocus
            : enabled
          if (!typeToFocus) return
          if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
          if (event.key.length !== 1 || event.key === ' ') return
        }
        const active = doc.activeElement
        if (typing(active) || inDialog(active)) return
        const composer = [...doc.querySelectorAll('[data-composer-input]')].find((c) => c.getClientRects().length && !inDialog(c))
        if (!composer) return
        composer.focus()
        const range = doc.createRange()
        range.selectNodeContents(composer)
        range.collapse(false)
        const sel = selection()
        sel.removeAllRanges()
        sel.addRange(range)
      }
      return {
        handle,
        setEnabled(value) { enabled = value !== false },
      }
    }
    // A new approval card takes keyboard focus once unless another editor or
    // dialog is active; Ctrl+Shift+A returns to it. dsh answers Enter (allow
    // once) and Esc (reject) only while the card has focus, and does not focus
    // a new card itself. This lives in the page rather than the Electron shell
    // so the official desktop app gets it too. Leaving the card does not
    // retrigger focus because each element is tracked once, so Enter outside
    // the card cannot approve. Unlike type-to-focus this has no setting: it
    // only moves focus once per new approval card.
    const APPROVAL_SELECTOR = '[data-approval-key]:not([aria-busy="true"]) [data-approval-scroll]'
    const createApprovalFocusHandler = ({
      doc = document,
      Observer = globalThis.MutationObserver,
      requestFrame = typeof globalThis.requestAnimationFrame === 'function'
        ? (callback) => globalThis.requestAnimationFrame(callback)
        : undefined,
    } = {}) => {
      const only = (event, code, shift) => event.ctrlKey && event.shiftKey === shift && !event.altKey && !event.metaKey && event.code === code
      const inDialog = (el) => el instanceof Element && !!el.closest('[role=dialog],[role=menu],[role=listbox]')
      const typing = (el) => el instanceof Element && (el.isContentEditable || !!el.closest('input,textarea,select,[role=combobox],[role=textbox],[role=searchbox]'))
      const findApproval = () => typeof doc.querySelector === 'function' ? doc.querySelector(APPROVAL_SELECTOR) : null
      const focusApproval = (target) => {
        target.scrollIntoView({ block: 'nearest' })
        target.focus()
      }
      const focusedApprovals = new WeakSet()
      const focusNewApproval = () => {
        const target = findApproval()
        if (!target || focusedApprovals.has(target)) return
        focusedApprovals.add(target)
        const active = doc.activeElement
        if (inDialog(active) || (typing(active) && active.getClientRects().length)) return
        focusApproval(target)
      }
      let disposed = false
      let scheduled = false
      // Streaming updates mutate the conversation many times per second; one
      // scan per frame is enough to notice a new approval card.
      const scheduleNewApproval = () => {
        if (disposed || scheduled) return
        scheduled = true
        const run = () => {
          scheduled = false
          if (!disposed) focusNewApproval()
        }
        if (requestFrame !== undefined) requestFrame(run)
        else run()
      }
      let observer
      if (typeof Observer === 'function') {
        observer = new Observer(scheduleNewApproval)
        const root = doc.body ?? doc.documentElement
        if (root) observer.observe(root, { childList: true, subtree: true })
      }
      focusNewApproval()
      const handle = (event) => {
        if (!only(event, 'KeyA', true)) return
        if (inDialog(event.target)) return
        const target = findApproval()
        if (!target) return
        event.preventDefault()
        event.stopPropagation()
        if (event.repeat) return
        focusApproval(target)
      }
      return {
        handle,
        focusNewApproval,
        dispose() {
          disposed = true
          observer?.disconnect()
        },
      }
    }
    function createSessionAllowApi() {
      return {
        async remember(sessionId, toolName, reason, callId, decision) {
          const response = await fetchDsh(APPROVAL_SESSION_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, toolName, reason, callId, decision }),
          })
          if (!response.ok) {
            const value = await response.json().catch(() => ({}))
            throw new Error(value.error ?? `HTTP ${response.status}`)
          }
          const value = await response.json().catch(() => null)
          if (value?.saved !== true) throw new Error('session allow response was not saved')
          return value
        },
      }
    }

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
    const recapEn = {
      'recap.label': 'recap:',
      'recap.aria': 'Session recap',
      'recap.dismiss': 'Dismiss recap',
    }
    const recapZh = {
      'recap.label': '回顾：',
      'recap.aria': '会话回顾',
      'recap.dismiss': '关闭回顾',
    }
    const approvalSessionEn = {
      escalation: 'Tool {toolName} requests privileged execution',
      'remember.tool': 'Check to stop asking for this tool for the rest of this session and reuse this choice; it is forgotten when the session ends or DSH restarts.',
      'remember.call': 'Check to reuse this choice when this exact call is requested again for the same reason in this session; any other command still asks. It is forgotten when the session ends or DSH restarts.',
      'remember.failed': 'Could not remember this choice for the session. The card is still open: try again, or uncheck “Remember my choice” to allow or reject once.',
    }
    const approvalSessionZh = {
      escalation: '工具 {toolName} 请求越权执行',
      'remember.tool': '勾选后，本会话内不再询问此工具，并沿用这次选择；会话结束或 DSH 重启后失效。',
      'remember.call': '勾选后，本会话内以相同原因再次请求完全相同的调用时沿用这次选择；其他命令仍会询问。会话结束或 DSH 重启后失效。',
      'remember.failed': '无法记住本次会话的选择。审批仍保留在此：请重试，或取消勾选“记住我的选择”后单次允许或拒绝。',
    }
    const recapStyles = {
      dock: {
        width: 'calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset))',
        margin: '0 auto',
      },
      bar: {
        display: 'flex', alignItems: 'flex-start', gap: 8, boxSizing: 'border-box',
        maxWidth: 'calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset))',
        margin: '0 auto', padding: '8px 12px', borderRadius: 'var(--dsw-radius-md)',
        border: '0.5px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-specific-menu)',
        color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px', fontStyle: 'italic',
      },
      label: { flex: 'none', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' },
      text: { flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' },
      close: {
        flex: 'none', border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)',
        cursor: 'pointer', font: 'inherit', fontSize: 16, lineHeight: '16px', padding: '0 2px',
      },
    }
    const compactionEn = {
      'compaction.title': 'Automatic compaction',
      'compaction.description': 'Condense older conversation as context pressure grows. This is lossy; originals stay in the session log. Manual /compact remains available.',
      'compaction.trigger': 'Trigger at context window',
      'compaction.headroom': 'Headroom (tokens)',
      'compaction.retain': 'Keep recent context',
      'compaction.triggerDescription': 'Pressure trigger: min(window × threshold, window − output reserve − headroom). More headroom means earlier compaction.',
      'compaction.headroomDescription': `Headroom tokens reserved for summarization (1–${COMPACTION_LIMITS.maxHeadroomTokens.toLocaleString('en-US')}). Model-specific budget errors can disable pressure compaction; reduce headroom if needed.`,
      'compaction.retainDescription': 'Percentage of window minus output reserve kept verbatim during pressure compaction.',
      'compaction.save': 'Save changes', 'compaction.saving': 'Saving…',
      'compaction.retry': 'Retry',
      'compaction.saved': 'Saved. Quit DSH with Stop tasks and quit, then relaunch to apply.',
      'compaction.restart': 'Changes apply after you quit with Stop tasks and quit and relaunch DSH.',
      'compaction.validation': `Use whole percentages from 1 to ${COMPACTION_LIMITS.maxPercent} and positive whole headroom tokens. Keep recent context must be less than the trigger threshold.`,
      'compaction.loading': 'Loading compaction settings…',
      'compaction.error': 'Unable to reach DSH settings. Try again.',
      'compaction.invalidStored': 'The stored policy is invalid. Review and save a valid policy to replace it.',
    }
    const compactionZh = {
      'compaction.title': '自动压缩',
      'compaction.description': '上下文压力增大时压缩较早的对话。压缩有损，原始内容保留在会话日志中，仍可随时使用 /compact。',
      'compaction.trigger': '触发阈值（上下文窗口百分比）',
      'compaction.headroom': '预留空间（令牌）',
      'compaction.retain': '保留最近对话（百分比）',
      'compaction.triggerDescription': '压力触发值：min(上下文窗口 × 阈值, 上下文窗口 − 输出预留 − 预留空间)。预留空间越大，压缩越早。',
      'compaction.headroomDescription': `为摘要预留的 token 余量（1–${COMPACTION_LIMITS.maxHeadroomTokens.toLocaleString('en-US')}）。模型特定预算错误可能禁用自动压力压缩，请降低该数值。`,
      'compaction.retainDescription': '压力压缩时按上下文窗口减去输出预留后的百分比保留最近对话原文。',
      'compaction.save': '保存更改', 'compaction.saving': '正在保存…',
      'compaction.retry': '重试',
      'compaction.saved': '已保存。请选择“停止任务并退出”退出 DSH，然后重新启动以应用更改。',
      'compaction.restart': '更改将在选择“停止任务并退出”并重新启动 DSH 后生效。',
      'compaction.validation': `请输入 1 到 ${COMPACTION_LIMITS.maxPercent} 的整数百分比和正整数预留令牌数；保留比例必须小于触发阈值。`,
      'compaction.loading': '正在加载压缩设置…',
      'compaction.error': '无法连接 DSH 设置服务，请重试。',
      'compaction.invalidStored': '存储的策略无效。请检查并保存有效策略以替换它。',
    }
    const promptEn = {
      'promptSuggestion.title': 'Prompt suggestions',
      'promptSuggestion.description': 'Show a gray suggestion for your next message in the empty composer after each reply. Tab accepts it into the draft without sending; Esc dismisses it. Off by default; each suggestion sends recent conversation text to your model provider as one short extra request, billed by your provider.',
      'promptSuggestion.saved': 'Saved.',
      'promptSuggestion.loading': 'Loading prompt suggestion settings…',
      'promptSuggestion.retry': 'Retry',
      'promptSuggestion.error': 'Unable to reach DSH settings. Try again.',
      'promptSuggestion.invalidStored': 'The stored prompt suggestion setting is invalid and is treated as off. Toggle it to save a valid value.',
      'ghost.accept': 'Tab to accept',
    }
    const promptZh = {
      'promptSuggestion.title': '提示词建议',
      'promptSuggestion.description': '每次回复后，在空输入框中以灰色显示下一句可能发送的消息。按 Tab 采纳到草稿（不会发送），按 Esc 忽略。默认关闭；每条建议会把最近的对话文本作为一次简短附加请求发送给你的模型服务商，由你的服务商计费。',
      'promptSuggestion.saved': '已保存。',
      'promptSuggestion.loading': '正在加载提示词建议设置…',
      'promptSuggestion.retry': '重试',
      'promptSuggestion.error': '无法连接 DSH 设置服务，请重试。',
      'promptSuggestion.invalidStored': '存储的提示词建议设置无效，已按关闭处理。切换开关即可保存有效值。',
      'ghost.accept': 'Tab 采纳',
    }

    const modelFavoritesEn = {
      'option.label': 'Favorite models',
      'option.value.one': '1 favorite',
      'option.value.other': '{count} favorites',
      'pane.title': 'Favorite models',
      'pane.loadingFavorites': 'Loading favorites…',
      'pane.loadFavoritesError': 'Could not load favorites: {message}',
      'pane.loading': 'Loading models…',
      'pane.loadError': 'Could not load models: {message}',
      'pane.loadErrorPlain': 'Could not load models.',
      'pane.providerFailure': '{name}: {message}',
      'pane.retry': 'Retry',
      'pane.heading.favorites': 'Favorites',
      'pane.heading.all': 'All models',
      'pane.empty': 'No favorite models yet. Manage favorites to pin models here.',
      'pane.noAvailableFavorites': 'None of your favorite models are available right now.',
      'pane.emptyCatalog': 'No models are available.',
      'pane.manage': 'Manage favorites',
      'pane.back': 'Back to favorites',
      'action.favorite': 'Add {model} to favorites',
      'action.unfavorite': 'Remove {model} from favorites',
      'error.limit': 'You can save up to {count} favorite models.',
      'error.saveFailed': 'Could not save favorites: {message}',
      'error.selectFailed': 'Could not switch model: {message}',
      'error.unavailable': 'Model selection is unavailable in this session.',
    }
    const modelFavoritesZh = {
      'option.label': '收藏的模型',
      'option.value.one': '{count} 个收藏',
      'option.value.other': '{count} 个收藏',
      'pane.title': '收藏的模型',
      'pane.loadingFavorites': '正在加载收藏…',
      'pane.loadFavoritesError': '无法加载收藏：{message}',
      'pane.loading': '正在加载模型…',
      'pane.loadError': '无法加载模型：{message}',
      'pane.loadErrorPlain': '无法加载模型。',
      'pane.providerFailure': '{name}：{message}',
      'pane.retry': '重试',
      'pane.heading.favorites': '收藏',
      'pane.heading.all': '全部模型',
      'pane.empty': '还没有收藏的模型。打开管理收藏即可固定常用模型。',
      'pane.noAvailableFavorites': '当前没有可用的收藏模型。',
      'pane.emptyCatalog': '当前没有可用的模型。',
      'pane.manage': '管理收藏',
      'pane.back': '返回收藏',
      'action.favorite': '收藏 {model}',
      'action.unfavorite': '取消收藏 {model}',
      'error.limit': '最多只能收藏 {count} 个模型。',
      'error.saveFailed': '无法保存收藏：{message}',
      'error.selectFailed': '无法切换模型：{message}',
      'error.unavailable': '当前会话无法选择模型。',
    }

    function sessionFileOf(address) {
      const prefix = 'dsh-resource://file/session/'
      if (!address.startsWith(prefix)) throw new Error('Markdown copy requires a Session file')
      const [remainder, query = ''] = address.slice(prefix.length).split('?')
      const separator = remainder.indexOf('/')
      if (separator <= 0 || separator === remainder.length - 1) throw new Error('Markdown copy requires a Session file')
      const host = /(?:^|&)host=([^&#]+)/.exec(query)?.[1]
      return {
        sessionId: decodeURIComponent(remainder.slice(0, separator)),
        path: decodeURIComponent(remainder.slice(separator + 1)),
        ...host === undefined ? {} : { hostId: decodeURIComponent(host) },
      }
    }

    function createDocumentSourceReader(remote) {
      return async (address, signal) => {
        const { sessionId, ...location } = sessionFileOf(address)
        signal.throwIfAborted()
        const result = await remote.workspaceFiles.readBytes(sessionId, location, {}, signal)
        signal.throwIfAborted()
        if (!result.ok) throw new Error(result.error.message)
        return new TextDecoder('utf-8', { fatal: true }).decode(result.value.data)
      }
    }

    function createCompactionApi({ timeoutMs = 15_000 } = {}) {
      const request = async (options = {}) => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const response = await fetchDsh(COMPACTION_PATH, { ...options, signal: controller.signal })
          if (!response.ok) {
            const value = await response.json().catch(() => ({}))
            const error = new Error(value.error ?? `HTTP ${response.status}`)
            error.status = response.status
            throw error
          }
          return await response.json()
        } finally { clearTimeout(timer) }
      }
      return {
        get: () => request(),
        put: (compaction) => request({
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(compaction),
        }),
      }
    }

    const DEFAULT_COMPACTION_FORM = { auto: true, thresholdPercent: '', headroomTokens: '', retainPercent: '' }
    const compactionErrorText = (error) => {
      const validation = error?.status >= 400 && error.status < 500
      return { key: validation ? 'compaction.validation' : 'compaction.error' }
    }
    // Display at most six decimal places; the baseline preserves stored values.
    const ratioToPercent = (ratio) => String(Number((ratio * 100).toFixed(6)))
    const percentToRatio = (percent) => Number(Number(percent).toFixed(6)) / 100
    const policyToForm = (policy) => ({
      auto: policy.auto,
      thresholdPercent: ratioToPercent(policy.thresholdRatio),
      headroomTokens: String(policy.headroomTokens),
      retainPercent: ratioToPercent(policy.retainRatio),
    })
    const baselineValue = (form, field, policyField, baseline) =>
      baseline && baseline.form[field] === form[field] ? baseline.policy[policyField] : undefined
    const formToPolicy = (form, baseline) => ({
      auto: form.auto,
      thresholdRatio: baselineValue(form, 'thresholdPercent', 'thresholdRatio', baseline) ?? percentToRatio(form.thresholdPercent),
      headroomTokens: baselineValue(form, 'headroomTokens', 'headroomTokens', baseline) ?? Number(form.headroomTokens),
      retainRatio: baselineValue(form, 'retainPercent', 'retainRatio', baseline) ?? percentToRatio(form.retainPercent),
    })
    const validPercent = (value) => {
      if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim())) return false
      const number = Number(value)
      return Number.isFinite(number) && number > 0 && number <= COMPACTION_LIMITS.maxPercent
    }
    const compactionValidation = (form) => {
      if (!validPercent(form.thresholdPercent) || !validPercent(form.retainPercent)) return 'compaction.validation'
      const headroom = form.headroomTokens.trim()
      if (!/^\d+$/.test(headroom)) return 'compaction.validation'
      if (!Number.isSafeInteger(Number(headroom)) || Number(headroom) < 1 || Number(headroom) > COMPACTION_LIMITS.maxHeadroomTokens) return 'compaction.validation'
      if (Number(form.retainPercent) >= Number(form.thresholdPercent)) return 'compaction.validation'
      return ''
    }

    const compactionStyles = {
      group: { display: 'flex', flexDirection: 'column' },
      row: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: '16px 0', borderBottom: '0.5px solid var(--dsw-alias-border-l2)' },
      text: { flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4, paddingRight: 24 },
      title: { fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)' },
      description: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' },
      input: { width: 112, height: 36, padding: '0 12px', border: 'none', borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary)', font: 'inherit' },
      status: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', padding: '12px 0' },
      error: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary)', padding: '12px 0' },
    }

    function CompactionText({ title, description }) {
      return h('div', { style: compactionStyles.text },
        h('div', { style: compactionStyles.title }, title),
        h('div', { style: compactionStyles.description }, description))
    }

    function CompactionSettingsRow({ api, t }) {
      const [form, setForm] = React.useState({ ...DEFAULT_COMPACTION_FORM })
      const [loading, setLoading] = React.useState(true)
      const [saving, setSaving] = React.useState(false)
      const [saved, setSaved] = React.useState(false)
      const [error, setError] = React.useState('')
      const [initialized, setInitialized] = React.useState(false)
      const pending = React.useRef(false)
      const mounted = React.useRef(true)
      const loadPending = React.useRef(false)
      const baseline = React.useRef(null)
      const requestSeq = React.useRef(0)
      const load = () => {
        if (loadPending.current) return
        const requestId = ++requestSeq.current
        loadPending.current = true
        baseline.current = null
        setLoading(true)
        setInitialized(false)
        setError('')
        api.get().then((policy) => {
          if (!mounted.current || requestId !== requestSeq.current) return
          const loaded = policyToForm(policy)
          baseline.current = { policy, form: loaded }
          setForm(loaded)
          setInitialized(true)
          if (policy.invalid === true) setError({ key: 'compaction.invalidStored' })
        }).catch((cause) => {
          if (!mounted.current || requestId !== requestSeq.current) return
          setError(compactionErrorText(cause))
          setInitialized(false)
        }).finally(() => {
          loadPending.current = false
          if (mounted.current) setLoading(false)
        })
      }
      React.useEffect(() => {
        mounted.current = true
        load()
        return () => { mounted.current = false }
      }, [])

      const update = (field, value) => {
        setSaved(false)
        setError('')
        setForm((current) => ({ ...current, [field]: value }))
      }
      const validation = compactionValidation(form)
      const invalidUnedited = baseline.current?.policy.invalid === true && Object.keys(form).every((field) => form[field] === baseline.current.form[field])
      const save = () => {
        if (pending.current || loading || !initialized || validation || invalidUnedited) return
        const requestId = ++requestSeq.current
        pending.current = true
        setSaving(true)
        setSaved(false)
        setError('')
        api.put(formToPolicy(form, baseline.current)).then((result) => {
          if (!mounted.current || requestId !== requestSeq.current) return
          if (!result?.compaction) throw new Error('Invalid compaction settings response')
          const loaded = policyToForm(result.compaction)
          baseline.current = { policy: result.compaction, form: loaded }
          setForm(loaded)
          setSaved(true)
        }).catch((cause) => {
          if (!mounted.current || requestId !== requestSeq.current) return
          setError(compactionErrorText(cause))
        }).finally(() => {
          pending.current = false
          if (mounted.current) setSaving(false)
        })
      }
      const numberRow = (field, label, suffix) => h('div', { style: compactionStyles.row },
        h(CompactionText, { title: t(label), description: suffix }),
        h('input', {
          type: 'number', inputMode: 'numeric', min: 1, max: field === 'headroomTokens' ? undefined : COMPACTION_LIMITS.maxPercent, step: 1,
          value: form[field], disabled: !form.auto || loading || saving || !initialized,
          'aria-label': t(label), style: compactionStyles.input,
          onChange: (event) => update(field, event.target.value),
        }))

      return h('div', { style: compactionStyles.group },
        h('div', { style: compactionStyles.row },
          h(CompactionText, { title: t('compaction.title'), description: t('compaction.description') }),
          h(Switch, { checked: form.auto, disabled: loading || saving || !initialized, label: t('compaction.title'), onChange: (value) => update('auto', value) })),
        numberRow('thresholdPercent', 'compaction.trigger', t('compaction.triggerDescription')),
        numberRow('headroomTokens', 'compaction.headroom', t('compaction.headroomDescription')),
        numberRow('retainPercent', 'compaction.retain', t('compaction.retainDescription')),
        validation ? h('div', { role: 'alert', style: compactionStyles.error }, t(validation)) : null,
        error ? h('div', { role: 'alert', style: compactionStyles.error }, t(error.key)) : null,
        !initialized && error ? h(Button, { variant: 'outline', disabled: loading || saving, onClick: load }, t('compaction.retry')) : null,
        saved ? h('div', { role: 'status', style: compactionStyles.status }, t('compaction.saved')) : null,
        loading ? h('div', { style: compactionStyles.status }, t('compaction.loading')) : null,
        h('div', { style: compactionStyles.row },
          h(CompactionText, { title: t('compaction.save'), description: t('compaction.restart') }),
          h(Button, { variant: 'primary', disabled: loading || saving || !initialized || !!validation, onClick: save }, saving ? t('compaction.saving') : t('compaction.save'))))
    }

    const promptSuggestionState = {
      enabled: false,
      visible: new Map(),
      listeners: new Set(),
      reelect: null,
      revision: 0,
    }
    const promptListenerHubs = new WeakMap()

    function registerPromptListeners(doc, handlers) {
      let hub = promptListenerHubs.get(doc)
      if (hub === undefined) {
        hub = {
          handlers: new Set(),
          keydown: (event) => { for (const handler of [...hub.handlers]) handler.onKeyDown(event) },
          composition: () => { for (const handler of [...hub.handlers]) handler.onCompositionStart() },
        }
        doc.addEventListener('keydown', hub.keydown, true)
        doc.addEventListener('compositionstart', hub.composition, true)
        promptListenerHubs.set(doc, hub)
      }
      hub.handlers.add(handlers)
      return () => {
        const current = promptListenerHubs.get(doc)
        if (current === undefined || !current.handlers.delete(handlers)) return
        if (current.handlers.size > 0) return
        doc.removeEventListener('keydown', current.keydown, true)
        doc.removeEventListener('compositionstart', current.composition, true)
        promptListenerHubs.delete(doc)
      }
    }

    function publishPromptSuggestion() {
      try { promptSuggestionState.reelect?.() } catch {}
    }

    function showPromptHint(sessionId, text) {
      if (text == null) {
        if (promptSuggestionState.visible.delete(sessionId)) publishPromptSuggestion()
        return
      }
      if (promptSuggestionState.visible.get(sessionId)?.text === text) return
      promptSuggestionState.visible.set(sessionId, { text })
      publishPromptSuggestion()
    }

    function setPromptSuggestionEnabled(enabled) {
      const next = enabled === true
      promptSuggestionState.revision += 1
      if (promptSuggestionState.enabled === next) return
      promptSuggestionState.enabled = next
      for (const listener of [...promptSuggestionState.listeners]) {
        try { listener(next) } catch {}
      }
    }

    function onPromptSuggestionEnabled(listener) {
      promptSuggestionState.listeners.add(listener)
      return () => promptSuggestionState.listeners.delete(listener)
    }

    function createPromptSuggestionSettingsApi({ timeoutMs = 15_000 } = {}) {
      const request = async (options = {}) => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const response = await fetchDsh(PROMPT_SUGGESTION_SETTINGS_PATH, { ...options, signal: controller.signal })
          if (!response.ok) {
            const value = await response.json().catch(() => ({}))
            const error = new Error(value.error ?? `HTTP ${response.status}`)
            error.status = response.status
            throw error
          }
          return await response.json()
        } finally { clearTimeout(timer) }
      }
      return {
        get: () => request(),
        put: (promptSuggestion) => request({
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(promptSuggestion),
        }),
      }
    }

    function PromptSuggestionSettingsRow({ api, t }) {
      const [enabled, setEnabled] = React.useState(false)
      const [loading, setLoading] = React.useState(true)
      const [saving, setSaving] = React.useState(false)
      const [saved, setSaved] = React.useState(false)
      const [error, setError] = React.useState('')
      const [invalidStored, setInvalidStored] = React.useState(false)
      const [initialized, setInitialized] = React.useState(false)
      const pending = React.useRef(false)
      const mounted = React.useRef(true)
      const requestSeq = React.useRef(0)
      const load = () => {
        const requestId = ++requestSeq.current
        setLoading(true)
        setInitialized(false)
        setError('')
        setInvalidStored(false)
        api.get().then((policy) => {
          if (!mounted.current || requestId !== requestSeq.current) return
          const next = policy?.enabled === true
          setEnabled(next)
          setPromptSuggestionEnabled(next)
          setInitialized(true)
          setInvalidStored(policy?.invalid === true)
        }).catch(() => {
          if (!mounted.current || requestId !== requestSeq.current) return
          setError('promptSuggestion.error')
          setInitialized(false)
        }).finally(() => {
          if (mounted.current) setLoading(false)
        })
      }
      React.useEffect(() => {
        mounted.current = true
        load()
        return () => { mounted.current = false }
      }, [])
      const update = (value) => {
        if (pending.current || loading || saving || !initialized) return
        const requestId = ++requestSeq.current
        pending.current = true
        setSaving(true)
        setSaved(false)
        setError('')
        api.put({ enabled: value }).then((result) => {
          if (!mounted.current || requestId !== requestSeq.current) return
          const policy = result?.promptSuggestion
          if (!policy || typeof policy.enabled !== 'boolean') throw new Error('Invalid prompt suggestion settings response')
          setEnabled(policy.enabled)
          setPromptSuggestionEnabled(policy.enabled)
          setInvalidStored(false)
          setSaved(true)
        }).catch(() => {
          if (!mounted.current || requestId !== requestSeq.current) return
          setError('promptSuggestion.error')
        }).finally(() => {
          pending.current = false
          if (mounted.current) setSaving(false)
        })
      }
      return h('div', { style: compactionStyles.group, 'data-dsh-linux-prompt-suggestion': 'settings' },
        h('div', { style: compactionStyles.row },
          h(CompactionText, { title: t('promptSuggestion.title'), description: t('promptSuggestion.description') }),
          h(Switch, { checked: enabled, disabled: loading || saving || !initialized, label: t('promptSuggestion.title'), onChange: update })),
        invalidStored ? h('div', { role: 'alert', style: compactionStyles.error }, t('promptSuggestion.invalidStored')) : null,
        error ? h('div', { role: 'alert', style: compactionStyles.error }, t(error)) : null,
        !initialized && error ? h(Button, { variant: 'outline', disabled: loading || saving, onClick: load }, t('promptSuggestion.retry')) : null,
        saved ? h('div', { role: 'status', style: compactionStyles.status, 'data-dsh-linux-prompt-suggestion': 'saved' }, t('promptSuggestion.saved')) : null,
        loading ? h('div', { style: compactionStyles.status }, t('promptSuggestion.loading')) : null)
    }

    // Upstream dsh-client-ui-conversation composer DOM contract: the dock anchors
    // inside the composer root, the overlay contains the candidate menu, and the
    // editor marks active IME composition. Unit tests assert these upstream markers.
    function promptComposerOf(anchor) {
      const root = anchor?.closest?.('[data-composer-dock]')?.parentElement ?? null
      return root === null ? null : { root, composing: Boolean(root.querySelector?.('[data-composer-composing]')) }
    }

    function promptMenuOpen(root) {
      const overlay = root.querySelector?.('[data-composer-overlay]')
      return overlay != null && [...(overlay.children ?? [])].some((child) => (child?.getBoundingClientRect?.().height ?? 0) > 0)
    }

    function promptRequestable(state) {
      return typeof state?.draft === 'string' && state.draft.trim() === '' && (state.attachmentIds?.length ?? 0) === 0
        && state.composing !== true && state.phase === 'plain'
    }

    function createPromptSuggestionEngine({
      sessionId, input, list, anchor, fetchImpl = fetchDsh, doc = document,
      isEnabled = () => promptSuggestionState.enabled,
      subscribeEnabled = onPromptSuggestionEnabled,
      show = showPromptHint,
      settleDelayMs = PROMPT_SUGGESTION_SETTLE_MS,
      setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
    }) {
      const readRunning = () => list?.getSnapshot?.()?.byId?.[sessionId]?.running
      let running = readRunning()
      let current = null
      let cachedText = null
      let abort = null
      let timer = null
      let stopped = false
      // epoch increments when a new turn starts and requestedEpoch records the
      // turn already requested, so one settled turn triggers at most one call.
      // observedSettle keeps a session that mounts already idle from requesting.
      let epoch = 0
      let requestedEpoch = -1
      let dismissed = false
      let observedSettle = false
      const snapshot = () => {
        try { return { ...input.state.getSnapshot(), composing: promptComposerOf(anchor())?.composing === true } }
        catch { return { draft: '', draftRev: -1, phase: 'inert', attachmentIds: [] } }
      }
      const mark = (state) => {
        const element = anchor()
        if (element?.dataset) element.dataset.dshLinuxPromptSuggestionState = state
      }
      mark('idle')
      const clearTimer = () => {
        if (timer !== null) { clearTimeoutImpl(timer); timer = null }
      }
      const abortRequest = () => {
        abort?.abort()
        abort = null
      }
      function hide(state = 'hidden') {
        if (current !== null) {
          current = null
          show(sessionId, null)
        }
        mark(state)
      }
      function display(text) {
        if (!text || stopped || dismissed || !isEnabled()) return
        if (current === text) return
        current = text
        show(sessionId, text)
        mark('shown')
      }
      function accept() {
        if (current === null) return false
        const state = snapshot()
        if (!promptRequestable(state)) { hide(); return false }
        const span = input.actions?.captureInsertion?.()
        if (span === undefined || span.draftRev !== state.draftRev
          || input.actions?.insertText?.(current, span) !== true) { hide(); return false }
        hide('accepted')
        cachedText = null
        dismissed = true
        input.focus?.()
        return true
      }
      async function request() {
        if (stopped || !isEnabled() || running !== false || dismissed) return
        if (!promptRequestable(snapshot())) return
        const requestEpoch = epoch
        mark('requesting')
        const controller = new AbortController()
        abort = controller
        try {
          const response = await fetchImpl(PROMPT_SUGGESTION_PATH, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId }), signal: controller.signal,
          })
          if (controller.signal.aborted || stopped || !isEnabled() || requestEpoch !== epoch) return
          if (!response || response.status !== 200) { mark('request-failed'); return }
          const data = await response.json().catch(() => null)
          const text = data && typeof data.hint === 'string' ? data.hint.trim() : ''
          if (!text || text.length > 240 || controller.signal.aborted || stopped || !isEnabled()) {
            mark('request-failed')
            return
          }
          if (requestEpoch !== epoch) { mark('request-failed'); return }
          cachedText = text
          if (running === false && !dismissed && promptRequestable(snapshot())) display(text)
        } catch {
          // Silent by design: a failed suggestion never interrupts the conversation.
          mark('request-failed')
        } finally {
          if (abort === controller) abort = null
        }
      }
      function maybeRequest() {
        if (stopped || !isEnabled() || running !== false || dismissed || current !== null || timer !== null || abort !== null) return
        if (!promptRequestable(snapshot())) return
        if (cachedText !== null) { display(cachedText); return }
        if (requestedEpoch === epoch) return
        requestedEpoch = epoch
        mark('pending')
        timer = setTimeoutImpl(() => {
          timer = null
          if (stopped || !isEnabled() || running !== false || dismissed || !promptRequestable(snapshot())) return
          void request()
        }, settleDelayMs)
      }
      function onState() {
        const state = snapshot()
        if (current !== null && !promptRequestable(state)) hide()
        if (!isEnabled()) return
        if (!promptRequestable(state)) {
          if (timer !== null) { clearTimer(); requestedEpoch = -1 }
          return
        }
        if (running === false && observedSettle && !dismissed) {
          if (cachedText !== null) display(cachedText)
          else maybeRequest()
        }
      }
      function onRunning(next) {
        const previous = running
        running = next
        if (next === true && previous !== true) {
          epoch += 1
          dismissed = false
          cachedText = null
          observedSettle = false
          requestedEpoch = -1
          clearTimer()
          abortRequest()
          hide('running')
        }
        if (previous === true && next === false) {
          observedSettle = true
          if (!isEnabled()) mark('disabled')
          else {
            mark('settling')
            maybeRequest()
          }
        }
      }
      function onEnabled(next) {
        if (next) return
        clearTimer()
        abortRequest()
        hide('hidden')
      }
      function onKeyDown(event) {
        if (current === null || event.isComposing || event.keyCode === 229) return
        const key = event.key
        if (key !== 'Tab' && key !== 'Escape') return
        const parts = promptComposerOf(anchor())
        if (parts === null || !parts.root.contains(anchor()) || !parts.root.contains(doc.activeElement)) return
        const active = doc.activeElement
        if (active?.getAttribute?.('contenteditable') !== 'true' && active?.isContentEditable !== true) return
        if (promptMenuOpen(parts.root)) return
        if (key === 'Escape') {
          dismissed = true
          cachedText = null
          hide('dismissed')
          return
        }
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
        if (!accept()) return
        event.preventDefault?.()
        event.stopPropagation?.()
      }
      function onCompositionStart() {
        if (timer !== null) { clearTimer(); requestedEpoch = -1 }
        hide('hidden')
      }
      const unregisterListeners = registerPromptListeners(doc, { onKeyDown, onCompositionStart })
      const offState = input.state.subscribe?.(onState)
      const offList = list?.subscribe?.(() => onRunning(readRunning()))
      const offEnabled = subscribeEnabled(onEnabled)
      return {
        stop() {
          stopped = true
          clearTimer()
          abortRequest()
          unregisterListeners()
          offState?.()
          offList?.()
          offEnabled?.()
          hide('idle')
        },
        accept, hide, onRunning, onState,
      }
    }

    function PromptSuggestionHost({ sessionId, input, list, fetchImpl }) {
      const anchorRef = React.useRef(null)
      React.useEffect(() => {
        if (!input?.state || anchorRef.current === null) return undefined
        const engine = createPromptSuggestionEngine({ sessionId, input, list, anchor: () => anchorRef.current, fetchImpl })
        return () => engine.stop()
      }, [sessionId, input, list, fetchImpl])
      return h('span', { ref: anchorRef, hidden: true, 'data-dsh-linux-prompt-suggestion-anchor': '' })
    }

    function PromptSuggestionGhost({ matched, t }) {
      const text = matched?.text
      if (typeof text !== 'string' || text === '') return null
      return h('span', { 'data-dsh-linux-prompt-suggestion': 'ghost' },
        text,
        h('span', { className: 'dsh-linux-prompt-suggestion-key', 'data-dsh-linux-prompt-suggestion': 'key' }, t('ghost.accept')))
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
        const response = await fetchDsh(path, options)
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

    function createRecapApi({ timeoutMs = 45_000 } = {}) {
      const generate = async (sessionId, { lastMarker, signal } = {}) => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        const abort = () => controller.abort()
        if (signal) {
          if (signal.aborted) controller.abort()
          else signal.addEventListener('abort', abort, { once: true })
        }
        try {
          const response = await fetchDsh(RECAP_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId,
              auto: true,
              ...(Number.isInteger(lastMarker) ? { lastMarker } : {}),
            }),
            signal: controller.signal,
          })
          if (response.status === 204) return null
          const value = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`)
          return value
        } finally {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
        }
      }
      return { generate }
    }

    function createRecapStore() {
      const markers = new Map()
      const recaps = new Map()
      return {
        get: (sessionId) => (markers.has(sessionId) ? markers.get(sessionId) : null),
        getRecap: (sessionId) => (recaps.has(sessionId) ? recaps.get(sessionId) : null),
        set: (sessionId, marker, text) => {
          markers.set(sessionId, marker)
          if (typeof text === 'string') recaps.set(sessionId, { text, marker })
        },
        dismiss: (sessionId) => { recaps.delete(sessionId) },
        clear: () => { markers.clear(); recaps.clear() },
      }
    }

    function createRecapController({ api, sessionId, store, onRecap }) {
      let disposed = false
      let running = false
      let initialized = false
      let pending

      const request = async () => {
        if (disposed || running || pending !== undefined) return
        const lastMarker = store.get(sessionId)
        const controller = new AbortController()
        pending = controller
        try {
          const result = await api.generate(sessionId, { lastMarker, signal: controller.signal })
          if (disposed || controller.signal.aborted || running) return
          const text = typeof result?.recap === 'string' ? result.recap.trim() : ''
          const marker = Number.isInteger(result?.marker) ? result.marker : null
          if (text === '' || marker === null) return
          if (lastMarker !== null && marker === lastMarker) return
          store.set(sessionId, marker, text)
          onRecap({ text, marker })
        } catch {
          // Automatic recaps are best-effort; the composer keeps working if the route fails.
        } finally {
          if (pending === controller) pending = undefined
        }
      }

      return {
        setRunning(next) {
          const value = Boolean(next)
          const completed = initialized && running && !value
          const initialIdle = !initialized && !value
          initialized = true
          running = value
          if (initialIdle) {
            const cached = store.getRecap(sessionId)
            if (cached !== null) onRecap(cached)
          }
          if (running) {
            if (pending !== undefined) {
              pending.abort()
              pending = undefined
            }
            // A new turn clears the old recap text; keep only its marker for deduplication.
            store.dismiss(sessionId)
            onRecap(null)
          } else if (completed || initialIdle) {
            void request()
          }
        },
        dispose() {
          disposed = true
          if (pending !== undefined) {
            pending.abort()
            pending = undefined
          }
        },
      }
    }

    function RecapLine({ text, t, onDismiss }) {
      return h('div', { style: recapStyles.dock, 'data-dsh-linux-recap': '' },
        h('div', { style: recapStyles.bar, role: 'status', 'aria-label': t('recap.aria') },
          h('span', { style: recapStyles.label }, t('recap.label')),
          h('span', { style: recapStyles.text }, text),
          h('button', {
            type: 'button', style: recapStyles.close, 'aria-label': t('recap.dismiss'),
            onClick: onDismiss,
          }, '×')))
    }

    function RecapDock({ sessionId, useSession, recapApi, recapStore, t }) {
      const running = useSession((snapshot) => snapshot.running)
      const runningRef = React.useRef(running)
      runningRef.current = running
      const [recap, setRecap] = React.useState(null)
      const controllerRef = React.useRef(null)
      React.useEffect(() => {
        setRecap(null)
        const controller = createRecapController({
          api: recapApi,
          sessionId,
          store: recapStore,
          onRecap: (next) => {
            if (controllerRef.current === controller) setRecap(next)
          },
        })
        controllerRef.current = controller
        controller.setRunning(runningRef.current)
        return () => {
          controller.dispose()
          controllerRef.current = null
        }
      }, [sessionId, recapApi, recapStore])
      React.useEffect(() => {
        controllerRef.current?.setRunning(running)
      }, [running, sessionId])
      if (!recap) return null
      return h(RecapLine, { text: recap.text, t, onDismiss: () => { recapStore.dismiss(sessionId); setRecap(null) } })
    }

    const skippedPluginsEn = {
      skipped: 'Not loaded: {names}. Open Plugins to see why.',
      restart: 'Updated for this version: {names}. Restart DSH to load them.',
    }
    const skippedPluginsZh = {
      skipped: '未加载：{names}。请打开“插件”查看原因。',
      restart: '已更新以适配当前版本：{names}。重启 DSH 后生效。',
    }
    // The Host answers once it has finished updating plugins, so ask only once.
    const loadSkippedPlugins = async () => {
      const response = await fetchDsh(SKIPPED_PLUGINS_PATH)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    const skippedPluginsText = (found, resolveText, t) => ['skipped', 'restart']
      .filter((key) => found[key].length > 0)
      .map((key) => t(key, { names: found[key].map(({ name, title }) => title === undefined ? name : resolveText(title)).join(', ') }))
      .join(' ')

    function SkippedPluginsNotice({ load, resolveText, t }) {
      const [found, setFound] = React.useState(null)
      React.useEffect(() => {
        let live = true
        load().then((value) => { if (live) setFound(value) })
          .catch((error) => { console.warn('dsh-linux: could not read which plugins were skipped', error) })
        return () => { live = false }
      }, [load])
      const text = found === null ? '' : skippedPluginsText(found, resolveText, t)
      if (text === '') return null
      return h(Toast, { text, icon: h(IconWarningOutlineRegular), holdMs: 12_000, onDone: () => setFound(null) })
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

    function createModelFavoritesApi({ timeoutMs = 15_000 } = {}) {
      const request = async (options = {}) => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const response = await fetchDsh(MODEL_FAVORITES_PATH, { ...options, signal: controller.signal })
          if (!response.ok) {
            const value = await response.json().catch(() => ({}))
            const error = new Error(value.error ?? `HTTP ${response.status}`)
            error.status = response.status
            throw error
          }
          return await response.json()
        } finally { clearTimeout(timer) }
      }
      return {
        get: () => request(),
        put: (favorites) => request({
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ favorites }),
        }),
      }
    }

    const favoritesErrorText = (error) => error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error)
    const favoritesKey = (provider, model) => `${provider}\0${model}`
    const isFavorite = (favorites, providerId, modelId) =>
      favorites.some((entry) => entry.provider === providerId && entry.model === modelId)
    const isCurrentModel = (current, providerId, modelId) =>
      current !== null && current !== undefined && current.provider === providerId && current.model === modelId
    const normalizeFavorites = (value) => {
      if (!Array.isArray(value)) return []
      const seen = new Set()
      const favorites = []
      for (const entry of value) {
        if (!entry || typeof entry !== 'object') continue
        const { provider, model } = entry
        if (typeof provider !== 'string' || provider.length === 0 || typeof model !== 'string' || model.length === 0) continue
        const id = favoritesKey(provider, model)
        if (seen.has(id) || favorites.length >= MODEL_FAVORITE_LIMIT) continue
        seen.add(id)
        favorites.push({ provider, model })
      }
      return favorites
    }
    const MODEL_PROVIDER_RANK = new Map([['deepseek-account', 0], ['deepseek-official', 1]])
    const orderModelProviders = (groups) => {
      // Mirrors provider-order.ts in dsh-client-ui-model-selection 0.3.0-rc.4 so favorites follow the shipped picker order.
      const rank = (id) => MODEL_PROVIDER_RANK.get(id) ?? MODEL_PROVIDER_RANK.size
      return groups.slice().sort((left, right) => rank(left.id) - rank(right.id))
    }

    function createModelFavoritesStore(api) {
      let snapshot = { favorites: [], loaded: false, loading: false, error: null }
      const listeners = new Set()
      let queue = Promise.resolve()
      const notify = () => { for (const listener of [...listeners]) listener() }
      const set = (patch) => {
        snapshot = { ...snapshot, ...patch }
        notify()
      }
      const enqueue = (run) => {
        const result = queue.then(run, run)
        queue = result.then(() => {}, () => {})
        return result
      }
      const loadNow = async () => {
        set({ loading: true, error: null })
        try {
          const value = await api.get()
          set({ favorites: normalizeFavorites(value?.favorites), loaded: true, loading: false, error: null })
          return { ok: true }
        } catch (error) {
          const message = favoritesErrorText(error)
          set({ loaded: false, loading: false, error: message })
          return { ok: false, message }
        }
      }
      const load = ({ refresh = false } = {}) => enqueue(async () => {
        if (snapshot.loaded && !refresh) return { ok: true }
        return await loadNow()
      })
      const toggle = (provider, model) => enqueue(async () => {
        // The store owns the loaded precondition; the pane only mirrors it for UI state.
        if (!snapshot.loaded) {
          const failure = await loadNow()
          if (!failure.ok) return failure
        }
        const before = snapshot.favorites
        const exists = isFavorite(before, provider, model)
        if (!exists && before.length >= MODEL_FAVORITE_LIMIT) return { ok: false, limit: true }
        const next = exists
          ? before.filter((entry) => !(entry.provider === provider && entry.model === model))
          : [...before, { provider, model }]
        set({ favorites: next, error: null })
        try {
          const value = await api.put(next)
          const saved = value?.modelFavorites?.favorites
          set({ favorites: Array.isArray(saved) ? normalizeFavorites(saved) : next, error: null, loaded: true })
          return { ok: true }
        } catch (error) {
          const message = favoritesErrorText(error)
          set({ favorites: before, error: message })
          return { ok: false, message }
        }
      })
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        load,
        toggle,
        dispose() { listeners.clear() },
      }
    }

    function useSnapshot(store) {
      const [snapshot, setSnapshot] = React.useState(() => store.getSnapshot())
      React.useEffect(() => {
        let active = true
        setSnapshot(store.getSnapshot())
        const unsubscribe = store.subscribe(() => { if (active) setSnapshot(store.getSnapshot()) })
        return () => { active = false; unsubscribe() }
      }, [store])
      return snapshot
    }

    function StarGlyph({ filled }) {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M8 1.6l1.9 4 4.4.6-3.2 3.1.8 4.4L8 11.6 4.1 13.7l.8-4.4L1.7 6.2l4.4-.6z',
          fill: filled ? 'currentColor' : 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
        }))
    }

    function ModelFavoriteLabel({ provider, model, placement, favorites, resolveText }) {
      const snapshot = useSnapshot(favorites)
      const starred = placement === 'option' && isFavorite(snapshot.favorites, provider.id, model.id)
      const badge = model.badge === undefined ? null
        : h(Tag, { tone: model.badge.tone, className: 'dsh-linux-fav-badge' }, resolveText(model.badge.text))
      const parts = []
      if (starred) parts.push(h('span', { className: 'dsh-linux-fav-marker', 'aria-hidden': 'true' }, '*'))
      if (badge !== null && placement === 'trigger') parts.push(badge)
      parts.push(h('span', { className: 'dsh-linux-fav-name' }, model.name))
      if (badge !== null && placement !== 'trigger') parts.push(badge)
      return h('span', { className: 'dsh-linux-fav-label' }, ...parts)
    }

    function ModelFavoritesSummary({ locked, openPane, favorites, selectable, t }) {
      const snapshot = useSnapshot(favorites)
      React.useEffect(() => {
        const current = favorites.getSnapshot()
        if (!current.loaded && !current.loading) void favorites.load()
      }, [])
      if (!selectable) return null
      const count = snapshot.favorites.length
      return h('button', {
        type: 'button', role: 'menuitem', className: 'dsh-linux-fav-summary',
        'data-model-menu-pane': MODEL_FAVORITES_PANE_KEY,
        'data-dsh-linux-favorites-count': String(count),
        disabled: locked,
        onClick: () => { openPane({ key: MODEL_FAVORITES_PANE_KEY, title: t('pane.title') }) },
      },
        h('span', { className: 'dsh-linux-fav-summary-label' }, t('option.label')),
        h('span', { className: 'dsh-linux-fav-summary-state' }, t(count === 1 ? 'option.value.one' : 'option.value.other', { count })),
        h(IconChevronRightOutlineRegular, { className: 'dsh-linux-fav-chevron', 'aria-hidden': true }))
    }

    function ModelFavoritesPane(props) {
      if (!props.selectable || props.directory === null) return null
      return h(ModelFavoritesPaneBody, props)
    }

    function ModelFavoritesPaneBody({
      locked, dismiss, reportFailure, favorites, directory, loadModels, selectModel, resolveText, t,
    }) {
      const [view, setView] = React.useState('favorites')
      const containerRef = React.useRef(null)
      const favoritesSnapshot = useSnapshot(favorites)
      const state = useSnapshot(directory)
      React.useEffect(() => {
        const snapshot = favorites.getSnapshot()
        if (!snapshot.loaded && !snapshot.loading) void favorites.load()
      }, [])
      React.useEffect(() => {
        if (directory.getSnapshot().status === 'idle') loadModels()
      }, [])
      React.useEffect(() => {
        const root = containerRef.current
        if (root === null || typeof root.querySelector !== 'function') return
        const target = root.querySelector('button[role="menuitemradio"]:not([disabled]), button[role="menuitem"]:not([disabled]), button[role="switch"]:not([disabled])')
        if (typeof target?.focus === 'function') target.focus()
      }, [view])
      const groups = orderModelProviders(state.groups)
      const busy = locked || state.status === 'selecting'
      const favoritesList = favoritesSnapshot.favorites
      const favoriteModels = []
      for (const group of groups) {
        for (const model of group.models) {
          if (isFavorite(favoritesList, group.id, model.id)) favoriteModels.push({ provider: group, model })
        }
      }
      const chooseModel = (providerId, modelId) => {
        if (busy) return
        if (isCurrentModel(state.current, providerId, modelId)) {
          dismiss()
          return
        }
        void Promise.resolve()
          .then(() => selectModel({ provider: providerId, model: modelId }))
          .then((result) => {
            if (result === undefined) {
              reportFailure(t('error.unavailable'))
              return
            }
            if (result === null || typeof result !== 'object') {
              reportFailure(t('error.selectFailed', { message: 'unknown error' }))
              return
            }
            if (result.ok) {
              dismiss()
              return
            }
            const error = result.error !== null && typeof result.error === 'object' ? result.error : null
            const detail = error === null ? 'unknown error' : `${error.code}: ${error.message}`
            reportFailure(t('error.selectFailed', { message: detail }))
          }, (error) => {
            const message = favoritesErrorText(error)
            reportFailure(t('error.selectFailed', { message }))
          })
      }
      const toggleFavorite = (providerId, modelId) => {
        // The store reloads before the first toggle; this UI guard keeps the pane read-only until loaded.
        if (locked || !favoritesSnapshot.loaded) return
        void favorites.toggle(providerId, modelId).then((result) => {
          if (result.ok) return
          if (result.limit) reportFailure(t('error.limit', { count: MODEL_FAVORITE_LIMIT }))
          else reportFailure(t('error.saveFailed', { message: result.message }))
        }).catch((error) => {
          reportFailure(t('error.saveFailed', { message: favoritesErrorText(error) }))
        })
      }
      const badgeOf = (model) => model.badge === undefined ? null
        : h(Tag, { tone: model.badge.tone, className: 'dsh-linux-fav-badge' }, resolveText(model.badge.text))
      const favoritesStatusNode = () => {
        if (favoritesSnapshot.error !== null && !favoritesSnapshot.loaded) {
          return h('div', { className: 'dsh-linux-fav-error' },
            h('span', null, t('pane.loadFavoritesError', { message: favoritesSnapshot.error })),
            h('button', {
              type: 'button', role: 'menuitem', className: 'dsh-linux-fav-retry',
              onClick: () => { void favorites.load() },
            }, t('pane.retry')))
        }
        return h('div', { className: 'dsh-linux-fav-status', role: 'status' }, t('pane.loadingFavorites'))
      }
      const directoryProblemNodes = () => {
        const nodes = []
        if (state.status === 'error') {
          const message = state.error === null
            ? t('pane.loadErrorPlain')
            : t('pane.loadError', { message: state.error })
          nodes.push(h('div', { className: 'dsh-linux-fav-error', key: 'directory-error' },
            h('span', null, message),
            h('button', {
              type: 'button', role: 'menuitem', className: 'dsh-linux-fav-retry',
              onClick: () => loadModels(),
            }, t('pane.retry'))))
        }
        for (const failure of state.failures) {
          nodes.push(h('div', { className: 'dsh-linux-fav-warning', key: `failure:${failure.id}` },
            h('span', null, t('pane.providerFailure', { name: failure.name, message: failure.message })),
            h('button', {
              type: 'button', role: 'menuitem', className: 'dsh-linux-fav-retry',
              onClick: () => loadModels(),
            }, t('pane.retry'))))
        }
        return nodes
      }
      const directoryLoading = (state.status === 'idle' || state.status === 'loading') && groups.length === 0
      const manageRow = (autoFocus) => h('button', {
        key: 'manage', type: 'button', role: 'menuitem', className: 'dsh-linux-fav-action',
        'data-dsh-linux-favorites-action': 'manage',
        disabled: busy, autoFocus, onClick: () => setView('manage'),
      }, t('pane.manage'))
      const backRow = () => h('button', {
        key: 'back', type: 'button', role: 'menuitem', className: 'dsh-linux-fav-action',
        'data-dsh-linux-favorites-action': 'back',
        disabled: busy, autoFocus: groups.length === 0, onClick: () => setView('favorites'),
      }, t('pane.back'))
      const favoriteRow = (provider, model, index) => {
        const selected = isCurrentModel(state.current, provider.id, model.id)
        return h('button', {
          key: favoritesKey(provider.id, model.id),
          type: 'button', role: 'menuitemradio', 'aria-checked': selected,
          'data-dsh-linux-favorite-provider': provider.id, 'data-dsh-linux-favorite-model': model.id,
          className: 'dsh-linux-fav-row', disabled: busy, autoFocus: index === 0,
          onClick: () => chooseModel(provider.id, model.id),
        },
          h('span', { className: 'dsh-linux-fav-row-copy' },
            h('span', { className: 'dsh-linux-fav-model' },
              h('span', { className: 'dsh-linux-fav-marker', 'aria-hidden': 'true' }, '*'),
              h('span', { className: 'dsh-linux-fav-model-name' }, model.name),
              badgeOf(model)),
            h('span', { className: 'dsh-linux-fav-provider' }, provider.name)),
          h('span', { className: 'dsh-linux-fav-check' }, selected ? h(IconCheckOutlineRegular, { 'aria-hidden': true }) : null))
      }
      const manageRowFor = (group, model) => {
        const selected = isCurrentModel(state.current, group.id, model.id)
        const favorited = isFavorite(favoritesList, group.id, model.id)
        return h('div', { className: 'dsh-linux-fav-manage-row', key: favoritesKey(group.id, model.id) },
          h('button', {
            type: 'button', role: 'menuitemradio', 'aria-checked': selected,
            'data-dsh-linux-favorite-provider': group.id, 'data-dsh-linux-favorite-model': model.id,
            className: 'dsh-linux-fav-row', disabled: busy,
            onClick: () => chooseModel(group.id, model.id),
          },
            h('span', { className: 'dsh-linux-fav-model' },
              h('span', { className: 'dsh-linux-fav-model-name' }, model.name),
              badgeOf(model)),
            h('span', { className: 'dsh-linux-fav-check' }, selected ? h(IconCheckOutlineRegular, { 'aria-hidden': true }) : null)),
          h('button', {
            type: 'button', role: 'switch', 'aria-checked': favorited,
            'aria-label': t(favorited ? 'action.unfavorite' : 'action.favorite', { model: model.name }),
            'data-dsh-linux-favorite-provider': group.id, 'data-dsh-linux-favorite-model': model.id,
            className: 'dsh-linux-fav-toggle', disabled: busy,
            onClick: () => toggleFavorite(group.id, model.id),
          }, h(StarGlyph, { filled: favorited })))
      }
      const renderFavoritesView = () => {
        if (!favoritesSnapshot.loaded) return [favoritesStatusNode()]
        const nodes = [...directoryProblemNodes()]
        if (favoriteModels.length === 0) {
          if (favoritesList.length > 0 && directoryLoading) {
            nodes.push(h('div', { key: 'directory-loading', className: 'dsh-linux-fav-status', role: 'status' }, t('pane.loading')))
          } else if (favoritesList.length > 0) {
            nodes.push(h('p', { key: 'empty', className: 'dsh-linux-fav-hint' }, t('pane.noAvailableFavorites')))
          } else {
            nodes.push(h('p', { key: 'empty', className: 'dsh-linux-fav-hint' }, t('pane.empty')))
          }
          nodes.push(manageRow(true))
          return nodes
        }
        nodes.push(h('div', { key: 'heading', className: 'dsh-linux-fav-heading' }, t('pane.heading.favorites')))
        favoriteModels.forEach(({ provider, model }, index) => { nodes.push(favoriteRow(provider, model, index)) })
        nodes.push(manageRow(false))
        return nodes
      }
      const renderManageView = () => {
        if (!favoritesSnapshot.loaded) return [favoritesStatusNode()]
        const nodes = [...directoryProblemNodes()]
        if (directoryLoading) {
          nodes.push(h('div', { key: 'directory-loading', className: 'dsh-linux-fav-status', role: 'status' }, t('pane.loading')))
        }
        if (groups.length === 0 && state.status === 'ready') {
          nodes.push(h('p', { key: 'empty-catalog', className: 'dsh-linux-fav-hint' }, t('pane.emptyCatalog')))
        }
        nodes.push(h('div', { key: 'heading', className: 'dsh-linux-fav-heading' }, t('pane.heading.all')))
        for (const group of groups) {
          nodes.push(h('div', { key: `group:${group.id}`, className: 'dsh-linux-fav-heading' }, group.name))
          for (const model of group.models) nodes.push(manageRowFor(group, model))
        }
        nodes.push(backRow())
        return nodes
      }
      return h('div', {
        className: 'dsh-linux-fav-pane', ref: containerRef,
        'data-dsh-linux-favorites-view': view,
      },
        view === 'favorites' ? renderFavoritesView() : renderManageView())
    }

    const selectApproval = (pendingInteraction) =>
      pendingInteraction?.kind === 'approval' && typeof pendingInteraction.answer === 'function' ? pendingInteraction : null
    // Mirrors isMcpTool in plugins/src/session-allow.js; the browser bundle
    // cannot import the host module.
    const isMcpToolName = (toolName) => toolName.startsWith('mcp__')
    // Mirrors ONE_SHOT_TOOLS in plugins/src/session-allow.js.
    const oneShotTool = (toolName) => ['github_push', 'github_create_pull_request'].includes(toolName)
    const canRememberApproval = (toolName, reason, callId) =>
      !oneShotTool(toolName) && (isMcpToolName(toolName) || (reason.trim() !== '' && callId !== undefined))
    const rememberDescriptionKey = (toolName, failed) => failed
      ? 'remember.failed'
      : (isMcpToolName(toolName) ? 'remember.tool' : 'remember.call')

    function SessionApprovalPanel(props) {
      const approval = props.matched
      const reason = approval.displayReason === undefined ? approval.reason : props.resolveText(approval.displayReason)
      const toolName = typeof approval.toolName === 'string' ? approval.toolName : ''
      const rawReason = typeof approval.reason === 'string' ? approval.reason : ''
      const canRemember = canRememberApproval(toolName, rawReason, approval.callId)
      const [rememberFailed, setRememberFailed] = React.useState(false)
      React.useEffect(() => { setRememberFailed(false) }, [approval.key])
      const answerAllow = () => approval.answer('allowed-once')
      const answerReject = () => approval.answer('rejected')
      const remember = (decision) => async () => {
        setRememberFailed(false)
        try {
          await props.rememberSession(toolName, rawReason, approval.callId, decision)
        } catch (error) {
          console.warn('dsh-linux: failed to remember approval choice', error)
          setRememberFailed(true)
          throw error
        }
        return decision === 'allow' ? answerAllow() : answerReject()
      }
      return props.renderFactorySlot('conversation.approval.card', {
        requestKey: approval.key,
        title: reason ?? props.t('escalation', { toolName }),
        ...(canRemember ? {
          description: props.t(rememberDescriptionKey(toolName, rememberFailed)),
        } : {}),
        ...(approval.callId === undefined ? {} : { callId: approval.callId }),
        canAnswer: () => approval.answerable,
        onAllow: answerAllow,
        onReject: answerReject,
        ...(canRemember ? { remember: { onAllow: remember('allow'), onReject: remember('reject') } } : {}),
      })
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'remote', 'remote:workspaceFiles'],
      apply(ctx) {
        const api = createImportApi(ctx)
        const compactionApi = createCompactionApi()
        const promptSuggestionApi = createPromptSuggestionSettingsApi()
        const recapApi = createRecapApi()
        const recapStore = createRecapStore()
        const modelFavorites = createModelFavoritesStore(createModelFavoritesApi())
        const sessionAllow = createSessionAllowApi()
        const readSource = createDocumentSourceReader(ctx.remote)
        const typeToFocus = createTypeToFocusHandler()
        const approvalFocus = createApprovalFocusHandler()
        // Fail closed until the host reports the saved setting; the shell's
        // window.__dshLinuxTypeToFocus still overrides this while it is set.
        typeToFocus.setEnabled(false)
        let typeToFocusDisposed = false
        window.addEventListener?.('keydown', typeToFocus.handle, true)
        window.addEventListener?.('keydown', approvalFocus.handle, true)
        void Promise.resolve()
          .then(() => fetchDsh(TYPE_TO_FOCUS_SETTINGS_PATH))
          .then((response) => (response?.ok ? response.json() : null))
          .then((value) => {
            if (!typeToFocusDisposed && typeof value?.typeToFocus === 'boolean') typeToFocus.setEnabled(value.typeToFocus)
          })
          .catch((error) => console.warn('dsh-linux: unable to load type-to-focus setting', error))
        // Fail closed until the initial settings read resolves; the settings row
        // updates the live state immediately when toggled.
        const initialRevision = promptSuggestionState.revision
        promptSuggestionState.visible.clear()
        promptSuggestionState.enabled = false
        promptSuggestionState.reelect = null
        ctx.locale.register(NS, { en, zh })
        ctx.locale.register(COMPACTION_NS, { en: compactionEn, zh: compactionZh })
        ctx.locale.register(PROMPT_NS, { en: promptEn, zh: promptZh })
        ctx.locale.register(DOCUMENT_NS, { en: documentEn, zh: documentZh })
        ctx.locale.register(RECAP_NS, { en: recapEn, zh: recapZh })
        ctx.locale.register(MODEL_FAVORITES_NS, { en: modelFavoritesEn, zh: modelFavoritesZh })
        ctx.locale.register(SKIPPED_PLUGINS_NS, { en: skippedPluginsEn, zh: skippedPluginsZh })
        ctx.locale.register(APPROVAL_SESSION_NS, { en: approvalSessionEn, zh: approvalSessionZh })
        const resolveText = (text) => {
          if (typeof ctx.locale.resolveText === 'function') return ctx.locale.resolveText(text)
          if (typeof text === 'string') return text
          return text?.en ?? ''
        }
        const resolveSessionModelAccess = (sessionId) => {
          // Mirrors upstream modelSelectable: ordinary and continuable subagent Sessions may select.
          const address = typeof ctx.sessions.subagentAddress === 'function'
            ? ctx.sessions.subagentAddress(sessionId)
            : undefined
          if (address !== undefined && address.mode !== 'continuable') return { selectable: false, directory: null }
          try {
            const directories = typeof ctx.get === 'function' ? ctx.get('modelDirectories') : ctx.modelDirectories
            const directory = directories?.directoryFor?.(sessionId) ?? null
            return { selectable: directory !== null, directory }
          } catch (error) {
            console.warn('dsh-linux: model directory lookup failed', error)
            return { selectable: false, directory: null }
          }
        }
        const disposeCompaction = ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
          name: 'settings.general.group.display.item', id: 'dsh-linux-compaction', order: 50, locale: COMPACTION_NS,
          inject: () => ({ api: compactionApi }),
        }, CompactionSettingsRow))
        const disposePromptSettings = ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
          name: 'settings.general.group.display.item', id: 'dsh-linux-prompt-suggestion', order: 60, locale: PROMPT_NS,
          inject: () => ({ api: promptSuggestionApi }),
        }, PromptSuggestionSettingsRow))
        const disposePromptHost = ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'dsh-linux-prompt-suggestion', order: 40,
          inject: (sessionId) => {
            const actx = ctx.sessions.scope?.(sessionId)
            const conversation = actx?.get?.('conversation')
            let input
            try { input = conversation?.input?.for?.(actx) } catch {}
            return { sessionId, input, list: ctx.sessions.list, fetchImpl: fetchDsh }
          },
        }, PromptSuggestionHost))
        let disposePromptPlaceholder = null
        const installPromptPlaceholder = () => {
          disposePromptPlaceholder?.()
          disposePromptPlaceholder = ctx.slots.register({
            name: 'conversation.input.placeholder', id: 'dsh-linux-prompt-suggestion', priority: 50, locale: PROMPT_NS,
            select: (owner) => promptSuggestionState.visible.get(owner?.sessionId) ?? null,
          }, PromptSuggestionGhost)
        }
        promptSuggestionState.reelect = installPromptPlaceholder
        const disposePromptPlaceholderSlot = ctx.slots.inject('conversation.input.placeholder', () => {
          installPromptPlaceholder()
          return () => {
            if (promptSuggestionState.reelect === installPromptPlaceholder) promptSuggestionState.reelect = null
            disposePromptPlaceholder?.()
            disposePromptPlaceholder = null
          }
        })
        const disposeImport = ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
          name: 'sidebar.session.action', id: 'dsh-linux-agent-session-import', locale: NS, inject: () => ({ api }),
        }, ImportSessionsAction))
        const disposeDocumentCopy = ctx.slots.inject('sidebar.right.tab.document.action', () => ctx.slots.register({
          name: 'sidebar.right.tab.document.action', key: MARKDOWN_BODY_ID, locale: DOCUMENT_NS, inject: () => ({ readSource }),
        }, CopyMarkdownAction))
        const disposeRecap = ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'dsh-linux-recap', order: 5, locale: RECAP_NS,
          inject: () => ({ recapApi, recapStore }),
        }, RecapDock))
        const disposeSkippedPlugins = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'dsh-linux-skipped-plugins', locale: SKIPPED_PLUGINS_NS,
          inject: () => ({ load: loadSkippedPlugins, resolveText }),
        }, SkippedPluginsNotice))
        const disposeSessionApproval = ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer',
          priority: 0,
          locale: APPROVAL_SESSION_NS,
          select: ({ pendingInteraction }) => selectApproval(pendingInteraction),
          inject: (sessionId) => ({
            resolveText,
            rememberSession: (toolName, reason, callId, decision) => sessionAllow.remember(sessionId, toolName, reason, callId, decision),
          }),
        }, SessionApprovalPanel))
        const disposeModelFavoritesLabel = ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label',
          inject: () => ({ favorites: modelFavorites, resolveText }),
        }, ModelFavoriteLabel))
        const disposeModelFavoritesSummary = ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options', id: MODEL_FAVORITES_PANE_KEY, order: -10, locale: MODEL_FAVORITES_NS,
          inject: (sessionId) => ({
            favorites: modelFavorites,
            selectable: resolveSessionModelAccess(sessionId).selectable,
          }),
        }, ModelFavoritesSummary))
        const disposeModelFavoritesPane = ctx.slots.inject('conversation.input.model.pane', () => ctx.slots.register({
          name: 'conversation.input.model.pane', key: MODEL_FAVORITES_PANE_KEY, locale: MODEL_FAVORITES_NS,
          inject: (sessionId) => {
            const access = resolveSessionModelAccess(sessionId)
            return {
              favorites: modelFavorites,
              selectable: access.selectable,
              directory: access.directory?.store ?? null,
              loadModels: () => {
                access.directory?.load?.()?.catch?.((error) => {
                  console.warn('dsh-linux: model directory load failed', error)
                })
              },
              // ModelDirectory.select resolves a RemoteResult and the Host rejects unavailable selections.
              selectModel: (selection) => {
                if (access.directory === null) throw new Error('model selection unavailable')
                return access.directory.select(selection)
              },
              resolveText,
            }
          },
        }, ModelFavoritesPane))
        const messageActions = document.createElement('style')
        messageActions.dataset.dshLinux = 'message-actions'
        messageActions.textContent = MESSAGE_ACTIONS_CSS
        document.head.append(messageActions)
        const modelFavoritesStyle = document.createElement('style')
        modelFavoritesStyle.dataset.dshLinux = 'model-favorites'
        modelFavoritesStyle.textContent = MODEL_FAVORITES_CSS
        document.head.append(modelFavoritesStyle)
        let disposed = false
        void promptSuggestionApi.get().then((policy) => {
          if (!disposed && promptSuggestionState.revision === initialRevision) {
            setPromptSuggestionEnabled(policy?.enabled === true)
          }
        }).catch(() => {})
        return () => {
          disposed = true
          typeToFocusDisposed = true
          window.removeEventListener?.('keydown', typeToFocus.handle, true)
          window.removeEventListener?.('keydown', approvalFocus.handle, true)
          approvalFocus.dispose()
          messageActions.remove()
          modelFavoritesStyle.remove()
          modelFavorites.dispose()
          promptSuggestionState.reelect = null
          promptSuggestionState.visible.clear()
          disposeCompaction()
          disposePromptSettings()
          disposePromptHost()
          disposeDocumentCopy()
          disposeImport()
          disposePromptPlaceholderSlot()
          disposeModelFavoritesLabel()
          disposeModelFavoritesSummary()
          disposeModelFavoritesPane()
          disposeRecap()
          disposeSkippedPlugins()
          disposeSessionApproval()
          recapStore.clear()
        }
      },
      _messageActionsCss: MESSAGE_ACTIONS_CSS,
      _skippedPluginsText: skippedPluginsText,
      _skippedPluginsEn: skippedPluginsEn,
      _skippedPluginsZh: skippedPluginsZh,
      _createImportApi: createImportApi,
      _createCompactionApi: createCompactionApi,
      _CompactionSettingsRow: CompactionSettingsRow,
      _compactionEn: compactionEn,
      _compactionZh: compactionZh,
      _PromptSuggestionSettingsRow: PromptSuggestionSettingsRow,
      _PromptSuggestionGhost: PromptSuggestionGhost,
      _createPromptSuggestionEngine: createPromptSuggestionEngine,
      _promptSuggestionState: promptSuggestionState,
      _showPromptHint: showPromptHint,
      _selectRecent: selectRecent,
      _copyDocumentText: copyDocumentText,
      _createDocumentSourceReader: createDocumentSourceReader,
      _createRecapApi: createRecapApi,
      _createRecapStore: createRecapStore,
      _createRecapController: createRecapController,
      _RecapDock: RecapDock,
      _RecapLine: RecapLine,
      _recapEn: recapEn,
      _recapZh: recapZh,
      _modelFavoritesCss: MODEL_FAVORITES_CSS,
      _modelFavoritesEn: modelFavoritesEn,
      _modelFavoritesZh: modelFavoritesZh,
      _createModelFavoritesApi: createModelFavoritesApi,
      _createModelFavoritesStore: createModelFavoritesStore,
      _ModelFavoritesLabel: ModelFavoriteLabel,
      _ModelFavoritesSummary: ModelFavoritesSummary,
      _ModelFavoritesPane: ModelFavoritesPane,
      _ModelFavoritesPaneBody: ModelFavoritesPaneBody,
      _MODEL_FAVORITES_PANE_KEY: MODEL_FAVORITES_PANE_KEY,
      _APPROVAL_SESSION_NS: APPROVAL_SESSION_NS,
      _APPROVAL_SESSION_PATH: APPROVAL_SESSION_PATH,
      _approvalSessionEn: approvalSessionEn,
      _approvalSessionZh: approvalSessionZh,
      _selectApproval: selectApproval,
      _SessionApprovalPanel: SessionApprovalPanel,
      _createSessionAllowApi: createSessionAllowApi,
      _canRememberApproval: canRememberApproval,
      _rememberDescriptionKey: rememberDescriptionKey,
      _createTypeToFocusHandler: createTypeToFocusHandler,
      _TYPE_TO_FOCUS_SETTINGS_PATH: TYPE_TO_FOCUS_SETTINGS_PATH,
      _createApprovalFocusHandler: createApprovalFocusHandler,
      _APPROVAL_SELECTOR: APPROVAL_SELECTOR,
    }
  },
})
