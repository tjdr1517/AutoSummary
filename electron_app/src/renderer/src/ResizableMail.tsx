import { Children, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

const MIN_WIDTH = 270
const MAX_WIDTH = 620
const key = 'coolcalendar:mail-list-width'
export function ResizableMail({mode, children}: {mode: 'list' | 'reading' | 'wide'; children: ReactNode}): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null)
  const drag = useRef<{x:number;width:number}|null>(null)
  const [maximum,setMaximum] = useState(MAX_WIDTH)
  const [width,setWidth] = useState(()=>{
    try { const saved=Number(localStorage.getItem(key));return saved>=MIN_WIDTH && saved<=MAX_WIDTH?saved:360 } catch { return 360 }
  })
  useEffect(()=>{
    const element=container.current
    if(!element) return
    const observer=new ResizeObserver(()=>{
      if(element.clientWidth>0) setMaximum(Math.max(MIN_WIDTH,Math.min(MAX_WIDTH,element.clientWidth-366)))
    })
    observer.observe(element);return()=>observer.disconnect()
  },[])
  const actual=Math.min(width,maximum)
  function save(next:number):void { try { localStorage.setItem(key,String(next)) } catch { /* Width can still be changed without local storage. */ } }
  const parts=Children.toArray(children)
  return <div ref={container} className={`unified-mail${mode !== 'list' ? ' reading' : ''}${mode === 'wide' ? ' wide' : ''}`} style={{'--mail-list-width':`${actual}px`} as CSSProperties}>
    {parts[0]}
    <div className="mail-resizer" role="separator" aria-label="쪽지 목록 너비" aria-orientation="vertical" tabIndex={0} aria-valuemin={MIN_WIDTH} aria-valuemax={maximum} aria-valuenow={Math.round(actual)} title="드래그 또는 방향키로 목록 너비 조절 · 두 번 클릭해 기본 너비"
      onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();e.currentTarget.focus();drag.current={x:e.clientX,width:actual};e.currentTarget.setPointerCapture(e.pointerId)}}
      onPointerMove={e=>{if(drag.current)setWidth(Math.max(MIN_WIDTH,Math.min(maximum,drag.current.width+e.clientX-drag.current.x)))}}
      onPointerUp={e=>{drag.current=null;save(actual);e.currentTarget.releasePointerCapture(e.pointerId)}}
      onPointerCancel={()=>{drag.current=null}}
      onDoubleClick={()=>{setWidth(360);save(360)}}
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return
        e.preventDefault()
        const next=e.key==='Home'?MIN_WIDTH:e.key==='End'?maximum:Math.max(MIN_WIDTH,Math.min(maximum,actual+(e.key==='ArrowRight'?20:-20)))
        setWidth(next);save(next)
      }}/>
    {parts[1]}
  </div>
}
