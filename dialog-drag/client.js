/**
 * dsh-dialog-drag, browser half: drag a modal dialog by its top header band to
 * move it aside so the page behind stays readable.
 *
 * DSH centers modal dialogs over a full-viewport mask and leaves them fixed.
 * This plugin offsets any `role="dialog" aria-modal="true"` element with CSS
 * `translate`, which composes with a dialog's own `transform`, and clamps the
 * offset inside the viewport. Everything is ARIA semantics and geometry; no
 * upstream CSS-module class name is used.
 *
 * Hand-written in the module-loader form DSH client bundles use; there is no
 * build step.
 */
window.__ModuleLoader__.load({
  id: 'dsh-dialog-drag',
  factory() {
    const DIALOG = '[role="dialog"][aria-modal="true"]'
    const INTERACTIVE = [
      'button', 'a', 'input', 'textarea', 'select', 'option', 'label', 'summary',
      '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="switch"]',
      '[role="radio"]', '[role="slider"]', '[role="spinbutton"]', '[role="textbox"]',
      '[role="searchbox"]', '[role="combobox"]', '[role="listbox"]', '[role="option"]',
      '[role="menu"]', '[role="menuitem"]', '[role="tab"]',
      '[contenteditable]',
    ].join(', ')
    // The title/header band at the top of the dialog is the drag surface. DSH's
    // Modal header is 58px tall and Settings' title row 54px; 64px covers both
    // without reaching into the scrolling body. This coupling is pinned in
    // dialog-drag/test/upstream.test.mjs for every upstream header it covers.
    const HEADER_HEIGHT = 64
    const VIEWPORT_MARGIN = 8

    function clampAxis(baseStart, size, offset, viewportSize) {
      const min = VIEWPORT_MARGIN - baseStart
      const max = viewportSize - VIEWPORT_MARGIN - baseStart - size
      if (min > max) return Math.round((min + max) / 2)
      return Math.round(Math.min(max, Math.max(min, offset)))
    }

    function apply(ctx) {
      const offsets = new WeakMap()
      const tracked = new Set()
      let active = null
      const hovered = new Set()

      function stateFor(dialog) {
        let state = offsets.get(dialog)
        if (state === undefined) {
          state = { dx: 0, dy: 0 }
          offsets.set(dialog, state)
          tracked.add(dialog)
        }
        return state
      }

      function pruneDetached() {
        for (const dialog of tracked) {
          if (!dialog.isConnected) {
            dialog.style.translate = ''
            dialog.style.cursor = ''
            dialog.style.userSelect = ''
            tracked.delete(dialog)
            offsets.delete(dialog)
          }
        }
        for (const dialog of hovered) {
          if (!dialog.isConnected) hovered.delete(dialog)
        }
      }

      function baseRect(dialog, state) {
        const rect = dialog.getBoundingClientRect()
        return {
          left: rect.left - state.dx,
          top: rect.top - state.dy,
          width: rect.width,
          height: rect.height,
        }
      }

      function roomToMove(base) {
        return base.width + VIEWPORT_MARGIN * 2 < window.innerWidth
          || base.height + VIEWPORT_MARGIN * 2 < window.innerHeight
      }

      function scrollsInside(node, dialog) {
        for (let current = node; current !== null && current !== dialog; current = current.parentElement ?? null) {
          const scrollsY = current.scrollHeight > current.clientHeight
          const scrollsX = current.scrollWidth > current.clientWidth
          if (!scrollsY && !scrollsX) continue
          const style = getComputedStyle(current)
          if (scrollsY && (style.overflowY === 'auto' || style.overflowY === 'scroll')) return true
          if (scrollsX && (style.overflowX === 'auto' || style.overflowX === 'scroll')) return true
        }
        return false
      }

      function inHeaderBand(target, dialog, event) {
        const rect = dialog.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right) return false
        if (event.clientY < rect.top || event.clientY > rect.top + HEADER_HEIGHT) return false
        if (target.closest(INTERACTIVE) !== null) return false
        const state = offsets.get(dialog)
        const dx = state?.dx ?? 0
        const dy = state?.dy ?? 0
        return roomToMove({ left: rect.left - dx, top: rect.top - dy, width: rect.width, height: rect.height })
      }

      function clearHoverCursors(except) {
        for (const hoveredDialog of [...hovered]) {
          if (hoveredDialog === except) continue
          if (active === null || active.dialog !== hoveredDialog) hoveredDialog.style.cursor = ''
          hovered.delete(hoveredDialog)
        }
      }

      function setHoverCursor(dialog, grab) {
        const cursor = grab ? 'grab' : ''
        if (dialog.style.cursor !== cursor) dialog.style.cursor = cursor
        if (grab) hovered.add(dialog)
        else hovered.delete(dialog)
      }

      function applyOffset(dialog, state) {
        dialog.style.translate = `${state.dx}px ${state.dy}px`
      }

      function clampDialog(dialog) {
        const state = offsets.get(dialog)
        if (state === undefined) return
        const base = baseRect(dialog, state)
        const dx = clampAxis(base.left, base.width, state.dx, window.innerWidth)
        const dy = clampAxis(base.top, base.height, state.dy, window.innerHeight)
        if (dx === state.dx && dy === state.dy) return
        state.dx = dx
        state.dy = dy
        applyOffset(dialog, state)
      }

      function onResize() {
        pruneDetached()
        for (const dialog of document.querySelectorAll(DIALOG)) clampDialog(dialog)
      }

      function startDrag(dialog, event) {
        pruneDetached()
        const state = stateFor(dialog)
        const pointerId = event.pointerId
        const startX = event.clientX
        const startY = event.clientY
        const startDx = state.dx
        const startDy = state.dy
        const rootStyle = document.documentElement?.style
        const previousStyles = {
          cursor: dialog.style.cursor,
          userSelect: dialog.style.userSelect,
          rootCursor: rootStyle?.cursor,
          rootUserSelect: rootStyle?.userSelect,
        }
        const setDragStyles = () => {
          if (rootStyle) {
            rootStyle.cursor = 'grabbing'
            rootStyle.userSelect = 'none'
          }
          dialog.style.cursor = 'grabbing'
          dialog.style.userSelect = 'none'
        }
        const restoreDragStyles = () => {
          if (rootStyle) {
            if (rootStyle.cursor === 'grabbing') rootStyle.cursor = previousStyles.rootCursor
            if (rootStyle.userSelect === 'none') rootStyle.userSelect = previousStyles.rootUserSelect
          }
          dialog.style.cursor = previousStyles.cursor
          dialog.style.userSelect = previousStyles.userSelect
        }
        let captured = false
        try {
          dialog.setPointerCapture?.(pointerId)
          captured = true
        } catch (error) {
          console.warn('dsh-dialog-drag: pointer capture failed; dragging continues with window listeners', error)
        }
        const onMove = moveEvent => {
          if (moveEvent.pointerId !== pointerId) return
          if (!dialog.isConnected) {
            finish()
            return
          }
          const rect = dialog.getBoundingClientRect()
          const left = rect.left - state.dx
          const top = rect.top - state.dy
          state.dx = clampAxis(left, rect.width, startDx + moveEvent.clientX - startX, window.innerWidth)
          state.dy = clampAxis(top, rect.height, startDy + moveEvent.clientY - startY, window.innerHeight)
          applyOffset(dialog, state)
        }
        const finish = endEvent => {
          if (endEvent && 'pointerId' in endEvent && endEvent.pointerId !== pointerId) return
          if (active !== controller) return
          active = null
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', finish)
          window.removeEventListener('blur', finish)
          if (captured) {
            try {
              dialog.releasePointerCapture?.(pointerId)
            } catch (error) {
              console.warn('dsh-dialog-drag: pointer capture release failed', error)
            }
          }
          restoreDragStyles()
          if (!dialog.isConnected) {
            dialog.style.translate = ''
            tracked.delete(dialog)
            offsets.delete(dialog)
          }
        }
        const controller = { dialog, finish }
        active = controller
        try {
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', finish)
          window.addEventListener('pointercancel', finish)
          window.addEventListener('blur', finish)
          setDragStyles()
        } catch (error) {
          try {
            finish()
          } catch (cleanupError) {
            console.warn('dsh-dialog-drag: drag setup cleanup failed', cleanupError)
          }
          throw error
        }
      }

      function onPointerDown(event) {
        if (active !== null || event.defaultPrevented) return
        if (event.isPrimary === false || event.button !== 0) return
        const target = event.target
        if (target === null || target === undefined || typeof target.closest !== 'function') return
        const dialog = target.closest(DIALOG)
        if (dialog === null) return
        if (!inHeaderBand(target, dialog, event) || scrollsInside(target, dialog)) return
        event.preventDefault()
        startDrag(dialog, event)
      }

      function onPointerOver(event) {
        pruneDetached()
        const target = event.target
        let dialog = null
        if (target && typeof target.closest === 'function') dialog = target.closest(DIALOG)
        clearHoverCursors(dialog)
        if (dialog === null) return
        if (active !== null && active.dialog === dialog) return
        setHoverCursor(dialog, inHeaderBand(target, dialog, event))
      }

      ctx.effect(() => {
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('pointerover', onPointerOver, true)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('pointerover', onPointerOver, true)
          window.removeEventListener('resize', onResize)
          if (active !== null) active.finish()
          clearHoverCursors()
          for (const dialog of tracked) {
            dialog.style.translate = ''
            dialog.style.cursor = ''
            dialog.style.userSelect = ''
          }
          tracked.clear()
        }
      }, 'dialog-drag: pointer and resize listeners')
    }

    return {
      name: 'dsh-dialog-drag',
      inject: [],
      apply,
      // Consumed by dialog-drag/test/harness.mjs so selector/constant
      // contracts are not duplicated in tests.
      selectors: { DIALOG, INTERACTIVE },
      constants: { HEADER_HEIGHT, VIEWPORT_MARGIN },
    }
  },
})
