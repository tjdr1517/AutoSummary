import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import init, { HwpDocument } from '@rhwp/core'
import { confirmAction } from './confirmation'
import type { DocumentEditorProps } from './DocumentEditor'
import {
  align, caretRect, collapsed, compare, format, hit, length, ordered, paragraphs, replace,
  sameStory, selectedText, selectionRects, start, step, styleAt, type LetterStyle, type PageRect, type Point, type TextRange
} from './hangul-range'

let engine: ReturnType<typeof init> | undefined
function loadEngine() {
  if (engine) return engine
  const context = document.createElement('canvas').getContext('2d')
  if (context) {
    let previousFont = ''
    Object.assign(globalThis, { measureTextWidth(font: string, text: string) {
      if (font !== previousFont) { context.font = font; previousFont = font }
      return context.measureText(text).width
    } })
  }
  return engine ??= init({ module_or_path: new URL('../../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url) })
    .catch(error => { engine = undefined; throw error })
}
const fonts = ['맑은 고딕','함초롬바탕','함초롬돋움','바탕','돋움','굴림','궁서','Arial','Times New Roman']
const sizes = [8,9,10,10.5,11,12,13,14,15,16,18,20,22,24,28,32,36,48,72]
interface HistoryEntry { snapshot: number; range: TextRange }
interface Page { index: number; count: number; width: number; height: number; image: string }
const emptyPage: Page = { index: 0, count: 0, width: 794, height: 1123, image: '' }

export default function HangulDocumentEditor({ bytes, name, readOnly, changed, ready, fail }: DocumentEditorProps): React.JSX.Element {
  const model = useRef<HwpDocument>(undefined)
  const range = useRef<TextRange>(collapsed(start))
  const input = useRef<HTMLTextAreaElement>(null)
  const pointer = useRef<number | null>(null)
  const composing = useRef(false)
  const pendingStyle = useRef<LetterStyle>({})
  const past = useRef<HistoryEntry[]>([]), future = useRef<HistoryEntry[]>([])
  const currentPage = useRef(0)
  const [page, setPage] = useState(emptyPage)
  const [caret, setCaret] = useState<PageRect>()
  const [selection, setSelection] = useState<PageRect[]>([])
  const [style, setStyle] = useState<LetterStyle>({})
  const [preedit, setPreedit] = useState('')
  const [error, setError] = useState('')
  const [rows, setRows] = useState(2), [columns, setColumns] = useState(2)
  const [tableOpen, setTableOpen] = useState(false)
  function paint(doc: HwpDocument, pageIndex: number) {
    const index = Math.max(0, Math.min(pageIndex, doc.pageCount() - 1))
    const size = JSON.parse(doc.getPageInfo(index))
    currentPage.current = index
    setPage({ ...size, index, count: doc.pageCount(), image: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(doc.renderPageSvg(index)) })
  }
  function select(doc: HwpDocument, next: TextRange, repaint = false, keepStyle = false) {
    if (!keepStyle) pendingStyle.current = {}
    range.current = next
    const rect = caretRect(doc, next.focus)
    if (repaint || rect.pageIndex !== currentPage.current) paint(doc, rect.pageIndex)
    setCaret(rect)
    setSelection(selectionRects(doc, next))
    setStyle({ ...styleAt(doc, ordered(next)[0]), ...pendingStyle.current })
    if (pointer.current === null && document.activeElement === input.current) {
      requestAnimationFrame(() => {
        if (document.activeElement === input.current) input.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    }
  }
  function run(action: (doc: HwpDocument) => void) {
    if (!model.current) return
    try { setError(''); action(model.current) }
    catch { setError('이 위치를 편집할 수 없습니다. 본문이나 표 안의 글자를 선택해 주세요.') }
  }
  function change(doc: HwpDocument, action: () => TextRange) {
    const entry = { snapshot: doc.saveSnapshot(), range: range.current }
    try { select(doc, action(), true, true) }
    catch (error) {
      doc.restoreSnapshot(entry.snapshot); doc.discardSnapshot(entry.snapshot)
      select(doc, entry.range, true)
      throw error
    }
    past.current.push(entry)
    if (past.current.length > 30) doc.discardSnapshot(past.current.shift()!.snapshot)
    future.current.splice(0).forEach(old => doc.discardSnapshot(old.snapshot))
    changed()
  }
  function history(redo: boolean) {
    run(doc => {
      const from = redo ? future : past, to = redo ? past : future
      const entry = from.current.pop()
      if (!entry) return
      to.current.push({ snapshot: doc.saveSnapshot(), range: range.current })
      doc.restoreSnapshot(entry.snapshot); doc.discardSnapshot(entry.snapshot)
      select(doc, entry.range, true); changed()
    })
    input.current?.focus({ preventScroll: true })
  }
  function write(value: string, target = range.current) {
    run(doc => change(doc, () => collapsed(replace(doc, target, value, pendingStyle.current))))
  }
  function applyStyle(value: LetterStyle) {
    run(doc => {
      const selection = range.current
      if (compare(selection.anchor, selection.focus)) {
        change(doc, () => { format(doc, selection, value); return selection })
      } else {
        Object.assign(pendingStyle.current, value)
        setStyle(old => ({ ...old, ...value }))
      }
    })
    input.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    let active = true
    void loadEngine().then(() => {
      if (!active) return
      const doc = bytes ? new HwpDocument(bytes) : HwpDocument.createEmpty()
      model.current = doc
      if (!bytes) doc.createBlankDocument()
      paint(doc, 0)
      ready(async unchanged => {
        if (unchanged && bytes) return bytes
        const result = /\.hwpx$/i.test(name) ? doc.exportHwpxWithReport() : doc.exportHwpWithReport()
        try {
          if (!result.hasBytes()) throw new Error('이 한글 문서를 저장할 수 없습니다.')
          const loss = JSON.parse(result.contentLoss())
          if (loss.count && !await confirmAction({ title: '일부 문서 요소를 저장할 수 없습니다', description: `원본 요소 ${loss.count}개를 보존할 수 없습니다. 현재 문서를 저장할까요?`, confirmLabel: '저장', cancelLabel: '돌아가기' })) throw new Error('저장을 취소했습니다.')
          return result.takeBytes()
        } finally { result.free() }
      })
    }).catch(() => { if (active) fail('이 한글 문서를 열 수 없습니다. 암호나 배포용 보호 설정을 확인해 주세요.') })
    return () => { active = false; model.current?.free(); model.current = undefined; past.current = []; future.current = [] }
  }, [bytes, name, ready, fail])
  const pageLoaded = page.count > 0
  useEffect(() => {
    if (readOnly || !pageLoaded) return
    run(doc => {
      const index=currentPage.current
      const point=index===0 ? start : hit(doc,index,0,0)
      if (point) select(doc,collapsed(point))
    })
    const frame=requestAnimationFrame(()=>input.current?.focus({preventScroll:true}))
    return ()=>cancelAnimationFrame(frame)
  }, [readOnly,pageLoaded])
  function pointAt(doc: HwpDocument, event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return hit(doc, page.index, (event.clientX - rect.left) * page.width / rect.width, (event.clientY - rect.top) * page.height / rect.height)
  }
  function press(event: PointerEvent<HTMLDivElement>) {
    if (readOnly || event.button !== 0) return
    event.preventDefault()
    input.current?.focus({ preventScroll: true })
    run(doc => {
      const p = pointAt(doc, event)
      if (!p) return
      const anchor = range.current.anchor
      select(doc, event.shiftKey && sameStory(anchor, p) ? { anchor, focus: p } : collapsed(p))
      pointer.current = event.pointerId
      event.currentTarget.setPointerCapture(event.pointerId)
    })
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== event.pointerId) return
    run(doc => {
      const next = pointAt(doc, event), anchor = range.current.anchor
      if (next && sameStory(anchor, next)) select(doc, { anchor, focus: next })
    })
  }
  function selectWord() {
    if (readOnly) return
    run(doc => {
      const p = range.current.focus
      const text = Array.from(selectedText(doc, { anchor: { ...p, offset: 0 }, focus: { ...p, offset: length(doc, p) } }))
      let left = Math.max(0, Math.min(p.offset, text.length - 1)), right = left + 1
      const word = (ch: string) => /[\p{L}\p{N}\p{M}_]/u.test(ch)
      if (text[left] && word(text[left])) {
        while (left > 0 && word(text[left - 1])) left--
        while (right < text.length && word(text[right])) right++
      }
      select(doc, { anchor: { ...p, offset: left }, focus: { ...p, offset: Math.min(right, text.length) } })
    })
  }
  function keydown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return
    const key = event.key.toLowerCase(), control = event.ctrlKey || event.metaKey
    const doc = model.current
    if (!doc) return
    const { anchor, focus } = range.current
    if (control && ['b', 'i', 'u'].includes(key)) {
      event.preventDefault()
      const property = key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline'
      applyStyle({ [property]: !style[property] })
    } else if (control && (key === 'z' || key === 'y')) {
      event.preventDefault(); history(key === 'y' || event.shiftKey)
    } else if (control && key === 'a') {
      event.preventDefault()
      const last = { ...focus, paragraph: paragraphs(doc, focus) - 1 }
      select(doc, { anchor: { ...focus, paragraph: 0, offset: 0 }, focus: { ...last, offset: length(doc, last) } })
    } else if (key === 'tab' && !control && !event.altKey && focus.cells?.length && focus.parent != null) {
      const parents = focus.cells.slice(0, -1)
      const cell = focus.cells[focus.cells.length - 1]
      const index = cell.cellIndex + (event.shiftKey ? -1 : 1)
      const tablePath = [...parents, { controlIndex: cell.controlIndex }]
      const table = JSON.parse(doc.getTableDimensionsByPath(focus.section, focus.parent, JSON.stringify(tablePath)))
      if (index >= 0 && index < table.cellCount) {
        event.preventDefault()
        select(doc, collapsed({ ...focus, paragraph: 0, offset: 0, cells: [...parents, { ...cell, cellIndex: index, cellParaIndex: 0 }] }))
      }
    } else if (key === 'enter') {
      event.preventDefault(); write('\n')
    } else if (key === 'backspace' || key === 'delete') {
      event.preventDefault()
      const target = compare(anchor, focus) ? range.current : { anchor, focus: step(doc, focus, key === 'backspace' ? -1 : 1) }
      if (compare(target.anchor, target.focus)) write('', target)
    } else if (['arrowleft','arrowright','arrowup','arrowdown','home','end'].includes(key)) {
      event.preventDefault()
      let next: Point = focus
      if (key === 'home' || key === 'end') {
        next = control ? { ...focus, paragraph: key === 'home' ? 0 : paragraphs(doc, focus) - 1 } : focus
        next = { ...next, offset: key === 'home' ? 0 : length(doc, next) }
      }
      else if (key === 'arrowleft' || key === 'arrowright') {
        next = !event.shiftKey && compare(anchor, focus) ? ordered(range.current)[key === 'arrowleft' ? 0 : 1] : step(doc, focus, key === 'arrowleft' ? -1 : 1)
      } else {
        const rect = caretRect(doc, focus), dy = key === 'arrowup' ? -1 : 1
        next = hit(doc, rect.pageIndex, rect.x, rect.y + rect.height * (dy < 0 ? -.65 : 1.65)) ?? focus
      }
      if (!event.shiftKey || sameStory(anchor, next)) select(doc, event.shiftKey ? { anchor, focus: next } : collapsed(next))
    }
  }
  function turnPage(index: number) {
    run(doc => {
      paint(doc, index)
      if (!readOnly) {
        const point = hit(doc, index, 0, 0)
        if (point) select(doc, collapsed(point))
      }
    })
  }
  const focusInput = () => input.current?.focus({ preventScroll: true })
  const box = (r: PageRect) => ({ left: 100*r.x/page.width+'%', top: 100*r.y/page.height+'%', width: 100*(r.width || 0)/page.width+'%', height: 100*r.height/page.height+'%' })
  const toggles = [['bold', '굵게', 'B'], ['italic', '기울임', 'I'], ['underline', '밑줄', 'U']] as const
  return <div className="hangul-document">
    {!readOnly && <div className="hangul-toolbar" role="toolbar" aria-label="문서 서식">
      <div className="hangul-tools"><button type="button" title="실행 취소 (Ctrl+Z)" aria-label="실행 취소" disabled={!past.current.length} onClick={()=>history(false)}>↶</button>
        <button type="button" title="다시 실행 (Ctrl+Y)" aria-label="다시 실행" disabled={!future.current.length} onClick={()=>history(true)}>↷</button></div>
      <div className="hangul-tools"><select aria-label="글꼴" value={style.fontName || fonts[0]} onChange={e=>applyStyle({fontName:e.target.value})}>
        {[...new Set([...(style.fontName?[style.fontName]:[]), ...fonts])].map(font=><option key={font}>{font}</option>)}</select>
        <select aria-label="글자 크기" value={(style.fontSize || 1000)/100} onChange={e=>applyStyle({fontSize:Number(e.target.value)*100})}>
        {[...new Set([...sizes,(style.fontSize || 1000)/100])].sort((a,b)=>a-b).map(size=><option key={size} value={size}>{size} pt</option>)}</select></div>
      <div className="hangul-tools">{toggles.map(([key,label,glyph])=><button type="button" key={key} className={'hangul-'+key}
        title={label} aria-label={label} aria-pressed={Boolean(style[key])} onMouseDown={e=>e.preventDefault()} onClick={()=>applyStyle({[key]:!style[key]})}>{glyph}</button>)}
        <label className="hangul-color" title="글자 색">A<input type="color" aria-label="글자 색" value={style.textColor || '#000000'} onChange={e=>applyStyle({textColor:e.target.value})}/></label></div>
      <div className="hangul-tools"><select aria-label="문단 정렬" defaultValue="" onChange={e=>{const value=e.target.value;run(doc=>change(doc,()=>{align(doc,range.current,value);return range.current}));e.target.value='';focusInput()}}>
        <option value="" disabled>문단 정렬</option>{[['left','왼쪽 정렬'],['center','가운데 정렬'],['right','오른쪽 정렬'],['justify','양쪽 정렬']].map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
        <button type="button" aria-expanded={tableOpen} disabled={Boolean(range.current.focus.cells)} onClick={()=>setTableOpen(!tableOpen)}>표 삽입</button></div>
      {tableOpen && <div className="hangul-tools hangul-table-options"><label>행 <input aria-label="새 표 행 수" type="number" min={1} max={30} value={rows} onChange={e=>setRows(Number(e.target.value))}/></label>
        <label>열 <input aria-label="새 표 열 수" type="number" min={1} max={12} value={columns} onChange={e=>setColumns(Number(e.target.value))}/></label>
        <button type="button" disabled={!Number.isInteger(rows)||rows<1||rows>30||!Number.isInteger(columns)||columns<1||columns>12} onClick={()=>{
          run(doc=>change(doc,()=>{const p=range.current.focus;doc.createTable(p.section,p.paragraph,p.offset,rows,columns);return collapsed(p)}))
          setTableOpen(false);focusInput()
        }}>넣기</button></div>}
    </div>}
    {error && <p role="alert">{error}</p>}
    <div className="hangul-paper-area">{page.image ? <div className={'hangul-paper'+(readOnly?'':' editable')} onPointerDown={press} onPointerMove={drag}
      onLostPointerCapture={()=>{pointer.current=null}} onDoubleClick={selectWord}>
      <img src={page.image} draggable={false} alt={name+' '+(page.index+1)+'쪽'}/>
      {!readOnly && selection.filter(r=>r.pageIndex===page.index).map((r,i)=><i key={i} className="hangul-selection" aria-hidden="true" style={box(r)}/>)}
      {!readOnly && caret && caret.pageIndex===page.index && <>
        <i className="hangul-caret" aria-hidden="true" style={{...box(caret),width:2}}/>
        {preedit && <span className="hangul-preedit" style={{...box(caret),width:'auto',fontSize:(style.fontSize || 1000)/100+'pt'}}>{preedit}</span>}
        <textarea ref={input} className="hangul-typing" aria-label="한글 문서 본문" spellCheck={false} style={{...box(caret),width:2}}
          onKeyDown={keydown} onCompositionStart={()=>{composing.current=true}} onCompositionUpdate={e=>setPreedit(e.data)}
          onCompositionEnd={e=>{composing.current=false;setPreedit('');if(e.data)write(e.data);e.currentTarget.value=''}}
          onInput={e=>{if(composing.current || (e.nativeEvent as InputEvent).isComposing)return;const el=e.currentTarget;if(el.value){write(el.value);el.value=''}}}
          onCopy={e=>{if(model.current){e.preventDefault();e.clipboardData.setData('text/plain',selectedText(model.current,range.current))}}}
          onCut={e=>{if(model.current && compare(range.current.anchor,range.current.focus)){e.preventDefault();e.clipboardData.setData('text/plain',selectedText(model.current,range.current));write('')}}}
          onPaste={e=>{e.preventDefault();write(e.clipboardData.getData('text/plain'))}}/>
      </>}
    </div>:<p role="status">문서를 여는 중…</p>}</div>
    <nav className="hangul-pages" aria-label="문서 쪽"><button type="button" aria-label="이전 쪽" disabled={!page.index} onClick={()=>turnPage(page.index-1)}>‹</button>
      <span>{page.count?page.index+1:0} / {page.count}쪽</span><button type="button" aria-label="다음 쪽" disabled={page.index+1>=page.count} onClick={()=>turnPage(page.index+1)}>›</button></nav>
  </div>
}
