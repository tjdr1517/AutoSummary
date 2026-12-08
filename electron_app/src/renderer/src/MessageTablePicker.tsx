import { useId, useRef, useState } from 'react'
import { WorkIcon } from './work-icons'

const side = 10
export function MessageTablePicker({ disabled, onInsert }: {
  disabled: boolean; onInsert: (rows: number, cols: number) => void
}): React.JSX.Element {
  const id = useId()
  const anchor = `--table-picker-${CSS.escape(id)}`
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState({ rows: 1, cols: 1 })
  return <>
    <button type="button" disabled={disabled} style={{ anchorName: anchor }} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open}
      aria-label="표 삽입" title="표 삽입" onMouseDown={e => e.preventDefault()}>
      <WorkIcon name="table" size={16}/>표<WorkIcon name="chevronDown" size={10}/>
    </button>
    <div id={id} ref={panel} popover="auto" style={{ positionAnchor: anchor }} role="dialog" aria-label="표 삽입" className="message-table-picker"
      onToggle={e => {
        const shown = e.currentTarget.matches(':popover-open')
        setOpen(shown)
        if (shown) {
          setSize({ rows: 1, cols: 1 })
          panel.current?.querySelector<HTMLButtonElement>('[role=gridcell]')?.focus({ preventScroll: true })
        }
      }}>
      <div className="table-picker-heading"><strong>표 삽입</strong><output>{size.rows}행 × {size.cols}열</output></div>
      <div role="grid" aria-label="표 크기 선택" aria-rowcount={side} aria-colcount={side} className="table-size-grid">
        {Array.from({ length: side }, (_, y) => <div role="row" key={y}>
          {Array.from({ length: side }, (_, x) => {
            const rows = y + 1, cols = x + 1
            return <button key={x} type="button" role="gridcell" aria-label={`${rows}행 ${cols}열`}
              aria-selected={rows <= size.rows && cols <= size.cols} tabIndex={rows === size.rows && cols === size.cols ? 0 : -1}
              disabled={disabled} onFocus={() => setSize({ rows, cols })}
              onPointerMove={e => { if (document.activeElement !== e.currentTarget) e.currentTarget.focus({ preventScroll: true }) }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.currentTarget.click()
                  return
                }
                const offsets: Record<string, [number, number]> = { ArrowLeft: [0,-1], ArrowRight: [0,1], ArrowUp: [-1,0], ArrowDown: [1,0] }
                const offset = offsets[e.key]
                if (!offset) return
                e.preventDefault()
                const row = Math.max(0, Math.min(side - 1, y + offset[0]))
                const col = Math.max(0, Math.min(side - 1, x + offset[1]))
                panel.current?.querySelectorAll<HTMLButtonElement>('[role=gridcell]')[row * side + col]?.focus()
              }} onClick={() => { panel.current?.hidePopover(); onInsert(rows, cols) }}/>
          })}
        </div>)}
      </div>
    </div>
  </>
}
