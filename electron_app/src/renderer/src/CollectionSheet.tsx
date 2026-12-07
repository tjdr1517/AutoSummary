import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { WorkIcon } from './work-icons'
import type { CollectionColumn } from '../../shared/school'
import { columnLetter, parseSheetClipboard, pasteSheet, sheetClipboard, sheetRange, type SheetCell } from './sheet-utils'
import './collection-sheet.css'

export type SheetEdit = {cell:SheetCell; value:string}

export function CollectionSheet({ columns, rows, onChange, disabled=false, minRows=1, maxRows=100, maxLength=500, label='입력 시트', onActiveColumn, onEditingCellChange }: {
  columns: CollectionColumn[]; rows: string[][]; onChange: (rows:string[][])=>void; disabled?:boolean
  minRows?:number; maxRows?:number; maxLength?:number; label?:string; onActiveColumn?:(col:number)=>void
  onEditingCellChange?:(edit:SheetEdit|null)=>void
}): React.JSX.Element {
  const root=useRef<HTMLDivElement>(null), input=useRef<HTMLInputElement|HTMLSelectElement|null>(null)
  const [active,setActive]=useState<SheetCell>({row:0,col:0}), [anchor,setAnchor]=useState<SheetCell>({row:0,col:0})
  const [editing,setEditing]=useState<SheetEdit|null>(null)
  useLayoutEffect(()=>{onEditingCellChange?.(editing)},[editing,onEditingCellChange])
  const editRef=useRef(editing);editRef.current=editing
  const composing=useRef(false), cellEditor=useRef(true)
  const [extraRows,setExtraRows]=useState(0)
  const [expanded,setExpanded]=useState(false), [error,setError]=useState('')
  const history=useRef<string[][][]>([]), future=useRef<string[][][]>([]), dragging=useRef(false)
  const pendingFocus=useRef(false), activeRef=useRef(active), focusRef=useRef(focus);activeRef.current=active;focusRef.current=focus
  useLayoutEffect(()=>{if(!pendingFocus.current)return;pendingFocus.current=false;const cell=activeRef.current;const target=root.current?.querySelector<HTMLElement>(`[data-sheet-cell="${cell.row}:${cell.col}"]`);const editor=target?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');if(editor){editor.focus({preventScroll:true});if(editor instanceof HTMLInputElement)editor.select()}else target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',inline:'nearest'})})
  const rowCount=Math.min(maxRows,Math.max(1,minRows,extraRows,rows.length))
  const range=sheetRange(anchor,active), value=(cell:SheetCell)=>rows[cell.row]?.[cell.col]||''
  useEffect(()=>{if(editing&&cellEditor.current&&!composing.current){input.current?.focus();if(input.current instanceof HTMLInputElement)input.current.setSelectionRange(input.current.value.length,input.current.value.length)}},[Boolean(editing)])
  useEffect(()=>{const release=()=>{if(dragging.current){dragging.current=false;focusRef.current(activeRef.current,true)}};window.addEventListener('pointerup',release);window.addEventListener('blur',release);return()=>{window.removeEventListener('pointerup',release);window.removeEventListener('blur',release)}},[])
  useEffect(()=>{history.current=[];future.current=[];if(active.col>=columns.length){setActive({row:0,col:0});setAnchor({row:0,col:0})}},[columns.length])
  function focus(cell:SheetCell, extend=false, availableRows=rowCount):void {
    const next={row:Math.max(0,Math.min(availableRows-1,cell.row)),col:Math.max(0,Math.min(columns.length-1,cell.col))}
    pendingFocus.current=true;setActive(next);if(!extend)setAnchor(next);onActiveColumn?.(next.col)

  }
  useEffect(()=>{
    if(active.row>=rowCount){focus({row:rowCount-1,col:active.col});editRef.current=null;setEditing(null)}
    else if(anchor.row>=rowCount)setAnchor({...anchor,row:rowCount-1})
  },[rowCount])
  function update(next:string[][]):void {if(disabled)return;history.current=[...history.current.slice(-49),rows.map(r=>[...r])];future.current=[];onChange(next);setError('')}
  function commit():void {
    const edit=editRef.current;if(!edit)return
    editRef.current=null;setEditing(null)
    if(edit.value!==value(edit.cell))update(pasteSheet(rows,[[edit.value]],edit.cell,columns.length,maxRows,maxLength))
  }
  function start(text?:string):void {if(disabled)return;cellEditor.current=true;setEditing({cell:active,value:text??value(active)})}
  function move(key:string,shift=false):void {
    let {row,col}=active
    if(key==='Tab'){col+=shift?-1:1;if(col>=columns.length){col=0;row++}if(col<0){col=columns.length-1;row--}}
    else if(key==='Enter')row+=shift?-1:1
    else if(key==='ArrowDown')row++
    else if(key==='ArrowUp')row--
    else if(key==='ArrowRight')col++
    else if(key==='ArrowLeft')col--
    if(row<0||row>=rowCount)return
    focus({row,col},shift&&key.startsWith('Arrow'))
  }
  function clear():void {
    if(disabled)return
    const next=rows.map(row=>[...row]);for(let r=range.top;r<=range.bottom;r++)for(let c=range.left;c<=range.right;c++)if(next[r])next[r][c]=''
    update(next)
  }
  function addRow():void {
    if(disabled||rowCount>=maxRows)return
    commit();setExtraRows(rowCount+1);focus({row:rowCount,col:0},false,rowCount+1)
  }
  function removeRows():void {
    if(disabled)return
    editRef.current=null;setEditing(null)
    const next=rows.map(row=>[...row]);next.splice(range.top,range.bottom-range.top+1)
    update(next);setExtraRows(Math.max(minRows,rowCount-(range.bottom-range.top+1)))
    focus({row:Math.min(range.top,Math.max(0,next.length-1)),col:active.col})
  }
  function undo(redo=false):void {
    if(disabled)return
    const from=redo?future:history,to=redo?history:future,next=from.current.pop();if(!next)return
    to.current.push(rows.map(r=>[...r]));onChange(next)
  }
  function keyDown(event:React.KeyboardEvent):void {
    if(event.nativeEvent.isComposing||event.key==='Process')return
    // Let the native dropdown handle opening, option navigation and selection.
    if(event.target instanceof HTMLSelectElement && !event.ctrlKey && !event.metaKey && !['Tab','Escape'].includes(event.key))return
    if(event.key==='Tab' && (event.shiftKey&&active.row===0&&active.col===0 || !event.shiftKey&&active.row===rowCount-1&&active.col===columns.length-1)){commit();return}
    if(editRef.current) {
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();editRef.current=null;setEditing(null);focus(active)}
      else if(event.key==='Tab'||event.key==='Enter'){event.preventDefault();event.stopPropagation();commit();move(event.key,event.shiftKey)}
      return
    }
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setExpanded(false);setAnchor(active);return}
    if(['Tab','Enter','ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();move(event.key,event.shiftKey)}
    else if(event.key==='F2'){event.preventDefault();start()}
    else if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();clear()}
    else if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){event.preventDefault();pendingFocus.current=true;setAnchor({row:0,col:0});setActive({row:rowCount-1,col:columns.length-1})}
    else if((event.ctrlKey||event.metaKey)&&['z','y'].includes(event.key.toLowerCase())){event.preventDefault();undo(event.shiftKey||event.key.toLowerCase()==='y')}
    else if(!event.ctrlKey&&!event.metaKey&&!event.altKey&&event.key.length===1){event.preventDefault();start(event.key)}
  }
  const editMenuId = useId()
  const editMenu = useRef<HTMLDivElement>(null)
  const multipleSelected = range.top !== range.bottom || range.left !== range.right
  return <div ref={root} data-editable={!disabled} data-handles-escape="true" className={`collection-sheet${expanded?' collection-sheet-expanded':''}`} aria-label={label} onKeyDown={event=>{
    if (event.key !== 'Escape') return
    const menuOpen = editMenu.current?.matches(':popover-open')
    if (!menuOpen && !expanded) return
    event.preventDefault()
    event.stopPropagation()
    if (menuOpen) editMenu.current?.hidePopover()
    else setExpanded(false)
  }}>
    {error&&<p className="work-form-error" role="alert">{error}</p>}
    <div className="sheet-viewport"><table role="grid" aria-label={label} aria-rowcount={rowCount+1} aria-colcount={columns.length+1} className="sheet-grid" style={{width:`max(100%, ${42 + 200 * columns.length}px)`}} onKeyDown={keyDown}
      onCopy={event=>{if(editRef.current)return;event.preventDefault();event.clipboardData.setData('text/plain',sheetClipboard(Array.from({length:range.bottom-range.top+1},(_,r)=>Array.from({length:range.right-range.left+1},(_,c)=>rows[r+range.top]?.[c+range.left]||''))))}}
      onPaste={event=>{if(disabled)return;const text=event.clipboardData.getData('text/plain');if(editRef.current&&!/[\t\r\n]/.test(text))return;event.preventDefault();try{const cells=parseSheetClipboard(text);if(active.row+cells.length>rowCount)throw new Error('붙여넣을 행이 부족합니다. 행 추가를 눌러 필요한 행을 먼저 만들어 주세요.');const next=pasteSheet(rows,cells,active,columns.length,rowCount,maxLength);editRef.current=null;setEditing(null);update(next);pendingFocus.current=true;setAnchor(active);setActive({row:active.row+cells.length-1,col:active.col+Math.max(...cells.map(r=>r.length))-1})}catch(reason){setError((reason as Error).message)}}}>
      <colgroup><col className="sheet-row-number"/>{columns.map((_,i)=><col key={i}/>)}</colgroup>
      <thead><tr className="sheet-labels"><th scope="col">#</th>{columns.map((column,c)=><th scope="col" key={c} className={c>=range.left&&c<=range.right?'sheet-column-selected':''}><div className="sheet-header-name"><span className="sheet-column-letter">{columnLetter(c)}</span><strong title={column.label}>{column.label}</strong>{column.required&&<span className="sheet-required">필수</span>}</div>{!disabled && column.type!=='text' && <small>{{number:'숫자',date:'YYYY-MM-DD',select:'목록에서 선택'}[column.type]}</small>}</th>)}</tr></thead>
      <tbody>{Array.from({length:rowCount},(_,r)=><tr key={r}><th scope="row" className={r>=range.top&&r<=range.bottom?'sheet-row-selected':''}><button type="button" aria-label={`${r+1}행 선택`} onKeyDown={e=>{if(e.key==='Enter'||e.key===' ')e.stopPropagation()}} onClick={()=>{commit();setAnchor({row:r,col:0});setActive({row:r,col:columns.length-1})}}>{r+1}</button></th>{columns.map((column,c)=>{
        const selected=r>=range.top&&r<=range.bottom&&c>=range.left&&c<=range.right,current=active.row===r&&active.col===c,edit=editing?.cell.row===r&&editing.cell.col===c
        return <td key={c} role="gridcell" aria-label={`${columnLetter(c)}${r+1} ${column.label}`} aria-selected={selected} aria-readonly={disabled} tabIndex={current?0:-1} data-sheet-cell={`${r}:${c}`} className={`${selected?'sheet-selected ':''}${current?'sheet-active ':''}${column.type==='number'?'sheet-number':''}`}
          onPointerDown={event=>{if(event.target instanceof HTMLInputElement&&current&&!disabled&&!event.shiftKey){cellEditor.current=false;if(!edit)setEditing({cell:{row:r,col:c},value:value({row:r,col:c})});return}if(column.type==='select'&&!disabled&&!event.shiftKey){commit();dragging.current=false;setActive({row:r,col:c});setAnchor({row:r,col:c});onActiveColumn?.(c);return}if(edit)return;event.preventDefault();commit();dragging.current=true;focus({row:r,col:c},event.shiftKey)}} onPointerEnter={()=>{if(dragging.current){setActive({row:r,col:c});onActiveColumn?.(c)}}}
          onDoubleClick={()=>{if(column.type==='select')return;cellEditor.current=true;if(!disabled)setEditing({cell:{row:r,col:c},value:value({row:r,col:c})})}}
          onCompositionStart={()=>{composing.current=true;cellEditor.current=true}} onCompositionEnd={()=>{composing.current=false}}>
          {column.type==='select'&&!disabled?<select ref={el=>{if(current)input.current=el}} aria-label={`${columnLetter(c)}${r+1} 입력`} tabIndex={current?0:-1} onFocus={()=>{if(!current){setActive({row:r,col:c});setAnchor({row:r,col:c});onActiveColumn?.(c)}}} value={rows[r]?.[c]||''} onChange={e=>{editRef.current=null;setEditing(null);update(pasteSheet(rows,[[e.target.value]],{row:r,col:c},columns.length,maxRows,maxLength))}}><option value="">{column.example?`예: ${column.example}`:'선택하세요'}</option>{rows[r]?.[c]&&!column.options.includes(rows[r][c])&&<option>{rows[r][c]}</option>}{column.options.map(o=><option key={o}>{o}</option>)}</select>:(edit || current&&!disabled)?<input ref={el=>{input.current=el}} aria-label={`${columnLetter(c)}${r+1} 입력`} maxLength={maxLength} placeholder={column.example?`예: ${column.example}`:undefined} value={edit?editing!.value:rows[r]?.[c]||''} onChange={e=>{cellEditor.current=true;setEditing({cell:{row:r,col:c},value:e.target.value})}} onBlur={commit}/>:<span className={!rows[r]?.[c]&&!disabled&&r===0&&column.example?'sheet-example':undefined}>{rows[r]?.[c]||(!disabled&&r===0&&column.example?`예: ${column.example}`:'')}</span>}

        </td>
      })}</tr>)}</tbody>
    </table></div>
    <div className="sheet-controls">
      {!disabled && <>
        <button type="button" disabled={rowCount>=maxRows} onClick={addRow}><WorkIcon name="plus" size={14}/>행 추가</button>
        <button type="button" popoverTarget={editMenuId}>편집<WorkIcon name="chevronDown" size={13}/></button>
        <div ref={editMenu} id={editMenuId} popover="auto" className="sheet-edit-menu" onClick={event=>{
          if ((event.target as HTMLElement).closest('button')) editMenu.current?.hidePopover()
        }}>
          <button type="button" disabled={!history.current.length} onClick={()=>undo()}>실행 취소</button>
          <button type="button" disabled={!future.current.length} onClick={()=>undo(true)}>다시 실행</button>
          <button type="button" onClick={clear}>선택 셀 비우기</button>
          <button type="button" onClick={removeRows}>선택 행 삭제</button>
        </div>
      </>}
      {disabled && <span>읽기 전용</span>}
      {multipleSelected && <span>{range.bottom-range.top+1}행 × {range.right-range.left+1}열 선택</span>}
      <button type="button" className="sheet-expand-button" onClick={()=>setExpanded(v=>!v)}><WorkIcon name={expanded?'close':'expand'} size={14}/>{expanded?'전체 화면 닫기':'전체 화면'}</button>
    </div>
  </div>
}
