/**
 * dsh-dialog-drag, browser half: drag a modal dialog by its top header band to
 * move it aside so the page behind stays readable, and drag the edges or
 * corners of Settings to resize it.
 *
 * DSH centers modal dialogs over a full-viewport mask and leaves them fixed.
 * This plugin offsets any `role="dialog" aria-modal="true"` element with CSS
 * `translate`, which composes with a dialog's own `transform`, and clamps the
 * offset inside the viewport. The Settings size is a style rule, so it applies
 * to every open without watching for the panel to mount. Everything is
 * attributes and geometry; no upstream CSS-module class name is used.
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
    // Only Settings holds enough to be worth resizing; the other dialogs are
    // sized to their content.
    const RESIZABLE = `[data-shortcut-modal="settings"]${DIALOG}`
    // The edge grip lies outside the panel because the options scrollbar runs
    // flush with its right edge. Corners also reach inside, clear of the close button.
    const EDGE_GRIP = 8
    const CORNER_GRIP = 14
    const MIN_WIDTH = 600
    const MIN_HEIGHT = 400
    const RESIZE_CURSORS = {
      '-1,0': 'ew-resize', '1,0': 'ew-resize', '0,-1': 'ns-resize', '0,1': 'ns-resize',
      '-1,-1': 'nwse-resize', '1,1': 'nwse-resize', '1,-1': 'nesw-resize', '-1,1': 'nesw-resize',
    }
    // Below this width upstream makes Settings fill the window.
    const RESIZE_MIN_VIEWPORT = 768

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
      const sizeRule = document.createElement('style')
      // Only the sides the user has dragged; upstream keeps sizing the other.
      const size = {}
      let rootCursorBeforeEdge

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

      // The Settings edges under the pointer: x and y are -1 (left/top),
      // 1 (right/bottom) or 0, or null when there is nothing to resize.
      function resizeEdgeAt(target, event) {
        if (window.innerWidth < RESIZE_MIN_VIEWPORT) return null
        const dialog = document.querySelector(RESIZABLE)
        if (dialog === null) return null
        const inside = target.closest(DIALOG) === dialog
        // Outside the panel only its own overlay counts, not a dialog stacked on top.
        const overlay = dialog.parentElement
        if (!inside && target !== overlay && target.parentElement !== overlay) return null
        if (inside && target.closest(INTERACTIVE) !== null) return null
        const rect = dialog.getBoundingClientRect()
        const fromLeft = event.clientX - rect.left
        const fromRight = rect.right - event.clientX
        const fromTop = event.clientY - rect.top
        const fromBottom = rect.bottom - event.clientY
        const nearestX = Math.min(fromLeft, fromRight)
        const nearestY = Math.min(fromTop, fromBottom)
        if (Math.min(nearestX, nearestY) < -EDGE_GRIP) return null
        const corner = nearestX < CORNER_GRIP && nearestY < CORNER_GRIP
        const sideX = fromLeft < fromRight ? -1 : 1
        const sideY = fromTop < fromBottom ? -1 : 1
        const x = corner || nearestX < 0 ? sideX : 0
        const y = corner || nearestY < 0 ? sideY : 0
        if (x === 0 && y === 0) return null
        return { dialog, x, y, cursor: RESIZE_CURSORS[`${x},${y}`] }
      }

      // The grip is over the mask, which inherits its cursor from the root.
      function setEdgeCursor(cursor) {
        const rootStyle = document.documentElement.style
        if (cursor !== null) {
          rootCursorBeforeEdge ??= rootStyle.cursor
          rootStyle.cursor = cursor
        } else if (rootCursorBeforeEdge !== undefined) {
          rootStyle.cursor = rootCursorBeforeEdge
          rootCursorBeforeEdge = undefined
        }
      }

      function clearHoverCursors(except) {
        for (const hoveredDialog of [...hovered]) {
          if (hoveredDialog === except) continue
          if (active === null || active.dialog !== hoveredDialog) hoveredDialog.style.cursor = ''
          hovered.delete(hoveredDialog)
        }
      }

      function setHoverCursor(dialog, cursor) {
        if (dialog.style.cursor !== cursor) dialog.style.cursor = cursor
        if (cursor !== '') hovered.add(dialog)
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
        const startDx = state.dx
        const startDy = state.dy
        startGesture(dialog, event, 'grabbing', (moveX, moveY) => {
          const base = baseRect(dialog, state)
          state.dx = clampAxis(base.left, base.width, startDx + moveX, window.innerWidth)
          state.dy = clampAxis(base.top, base.height, startDy + moveY, window.innerHeight)
          applyOffset(dialog, state)
        })
      }

      // One axis of a resize: move the dragged side, keep the other one.
      function resizeAxis(start, end, side, move, minSize, viewportSize) {
        const min = Math.min(minSize, end - start)
        if (side < 0) start = Math.min(end - min, Math.max(VIEWPORT_MARGIN, start + move))
        if (side > 0) end = Math.max(start + min, Math.min(viewportSize - VIEWPORT_MARGIN, end + move))
        return { start, size: end - start }
      }

      function applySize() {
        const width = size.width === undefined ? ''
          : `width: ${size.width}px; max-width: calc(100vw - ${VIEWPORT_MARGIN * 2}px);`
        const height = size.height === undefined ? ''
          : `height: min(${size.height}px, calc(100vh - ${VIEWPORT_MARGIN * 2}px));`
        sizeRule.textContent = `@media (min-width: ${RESIZE_MIN_VIEWPORT}px) { ${RESIZABLE} { ${width} ${height} } }`
      }

      function startResize({ dialog, x, y, cursor }, event) {
        pruneDetached()
        const state = stateFor(dialog)
        const from = dialog.getBoundingClientRect()
        document.head.append(sizeRule)
        startGesture(dialog, event, cursor, (moveX, moveY) => {
          const horizontal = resizeAxis(from.left, from.right, x, moveX, MIN_WIDTH, window.innerWidth)
          const vertical = resizeAxis(from.top, from.bottom, y, moveY, MIN_HEIGHT, window.innerHeight)
          if (x !== 0) size.width = horizontal.size
          if (y !== 0) size.height = vertical.size
          applySize()
          // The overlay recenters the panel at its new size; offset that away.
          const base = baseRect(dialog, state)
          state.dx = horizontal.start - base.left
          state.dy = vertical.start - base.top
          applyOffset(dialog, state)
        })
      }

      function startGesture(dialog, event, cursor, onDelta) {
        const pointerId = event.pointerId
        const startX = event.clientX
        const startY = event.clientY
        const rootStyle = document.documentElement?.style
        const previousStyles = {
          cursor: dialog.style.cursor,
          userSelect: dialog.style.userSelect,
          rootCursor: rootStyle?.cursor,
          rootUserSelect: rootStyle?.userSelect,
        }
        const setDragStyles = () => {
          if (rootStyle) {
            rootStyle.cursor = cursor
            rootStyle.userSelect = 'none'
          }
          dialog.style.cursor = cursor
          dialog.style.userSelect = 'none'
        }
        const restoreDragStyles = () => {
          if (rootStyle) {
            if (rootStyle.cursor === cursor) rootStyle.cursor = previousStyles.rootCursor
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
          onDelta(moveEvent.clientX - startX, moveEvent.clientY - startY)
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
        const edge = resizeEdgeAt(target, event)
        if (edge !== null) {
          event.preventDefault()
          startResize(edge, event)
          return
        }
        const dialog = target.closest(DIALOG)
        if (dialog === null) return
        if (!inHeaderBand(target, dialog, event) || scrollsInside(target, dialog)) return
        event.preventDefault()
        startDrag(dialog, event)
      }

      function onHover(event) {
        pruneDetached()
        const target = event.target
        let dialog = null
        let edge = null
        if (target && typeof target.closest === 'function') {
          dialog = target.closest(DIALOG)
          if (active === null) edge = resizeEdgeAt(target, event)
        }
        if (active === null) setEdgeCursor(edge?.cursor ?? null)
        clearHoverCursors(dialog)
        if (dialog === null) return
        if (active !== null && active.dialog === dialog) return
        setHoverCursor(dialog, edge?.cursor ?? (inHeaderBand(target, dialog, event) ? 'grab' : ''))
      }

      ctx.effect(() => {
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('pointerover', onHover, true)
        document.addEventListener('pointermove', onHover, true)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('pointerover', onHover, true)
          document.removeEventListener('pointermove', onHover, true)
          window.removeEventListener('resize', onResize)
          if (active !== null) active.finish()
          clearHoverCursors()
          setEdgeCursor(null)
          sizeRule.remove()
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
      selectors: { DIALOG, INTERACTIVE, RESIZABLE },
      constants: { HEADER_HEIGHT, VIEWPORT_MARGIN, MIN_WIDTH, MIN_HEIGHT },
    }
  },
})
