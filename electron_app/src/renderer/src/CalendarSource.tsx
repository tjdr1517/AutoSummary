import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy,RenderTask } from 'pdfjs-dist'
import type { PlanSource } from './calendar-document'
import { locateSource,searchSource,planIndex,type Candidate } from './calendar-import'
import { WorkIcon } from './work-icons'

function PdfSheet({pdf,page,fail}:{pdf:PDFDocumentProxy;page:number;fail:()=>void}) {
  const canvas=useRef<HTMLCanvasElement>(null)
  const [near,setNear]=useState(false)
  const [rendered,setRendered]=useState(false)
  useEffect(()=>{
    const el=canvas.current!
    const observer=new IntersectionObserver(([entry])=>setNear(entry.isIntersecting),{
      root:el.closest('.plan-paper'),rootMargin:'350px'
    })
    observer.observe(el)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    let active=true
    let task:RenderTask|undefined
    if(!near)return
    const target=canvas.current!
    setRendered(false)
    void (async()=>{
      const sheet=await pdf.getPage(page+1)
      if(!active)return
      const base=sheet.getViewport({scale:1})
      const viewport=sheet.getViewport({scale:Math.min(1700/base.width,3200/base.height)})
      const buffer=document.createElement('canvas')
      buffer.width=Math.ceil(viewport.width);buffer.height=Math.ceil(viewport.height)
      task=sheet.render({canvas:buffer,viewport})
      await task.promise
      const output=canvas.current
      if(!active || !output)return
      output.width=buffer.width;output.height=buffer.height
      output.getContext('2d')!.drawImage(buffer,0,0)
      setRendered(true)
    })().catch(()=>{if(active)fail()})
    return ()=>{active=false;task?.cancel();target.width=0;target.height=0}
  },[pdf,page,near])
  return <canvas ref={canvas} aria-label={page+1+'쪽 원문'} style={{visibility:rendered?'visible':'hidden'}}/>
}

export function CalendarSource({source,text,row,filename,collapse,empty}:{collapse:()=>void;empty:boolean;source?:PlanSource;text:string;row:Candidate;filename:string}) {
  const [plain,setPlain]=useState(!source?.pdf)
  const [failed,setFailed]=useState(false)
  const [zoom,setZoom]=useState(100)
  const [pdf,setPdf]=useState<PDFDocumentProxy>()
  const [page,setPage]=useState(0)
  const [wide,setWide]=useState(false)
  const [search,setSearch]=useState('')
  const [finding,setFinding]=useState(false)
  const [result,setResult]=useState(0)
  const [jump,setJump]=useState(0)
  const pane=useRef<HTMLDivElement>(null)
  const drag=useRef<{x:number;y:number}|undefined>(undefined)
  const anchor=useRef<{x:number;y:number;left:number;top:number}|undefined>(undefined)
  const pages=useMemo(()=>plain?[{text,runs:[]}]:source!.pages,[plain,source,text])
  const indexes=useMemo(()=>pages.map(page=>planIndex(page.text)),[pages])
  const evidence=useMemo(()=>empty?null:locateSource(indexes,row),[indexes,row.evidence,row.originalTitle,row.title,empty])
  const results=useMemo(()=>searchSource(indexes,search),[indexes,search])
  const searching=!!search.trim()
  const hit=searching?results[result]:evidence
  function fail(){setFailed(true);setPlain(true)}
  useEffect(()=>{
    const file=source?.pdf
    if(!file)return
    let active=true
    let destroy:(()=>void)|undefined
    void (async()=>{
      const [viewer,bytes]=await Promise.all([import('pdfjs-dist'),file.arrayBuffer()])
      if(!active)return
      const loading=viewer.getDocument({data:new Uint8Array(bytes)})
      destroy=()=>void loading.destroy()
      const doc=await loading.promise
      if(active)setPdf(doc)
    })().catch(()=>{if(active)fail()})
    return ()=>{active=false;destroy?.()}
  },[source?.pdf])
  function backToEvidence(){
    setFinding(false);setSearch('');setResult(0);setJump(n=>n+1)
  }
  useEffect(backToEvidence,[row.evidence,row.originalTitle,row.title])
  function turn(delta:number){
    if(results.length)setResult(n=>(n+delta+results.length)%results.length)
  }
  function goToPage(i:number){
    const el=pane.current!
    const sheet=el.children[i] as HTMLElement
    if(sheet)el.scrollTo({top:sheet.offsetTop-10,left:0})
  }
  function scale(value:number,x?:number,y?:number){
    const el=pane.current!
    const next=Math.max(80,Math.min(250,value))
    if(next===zoom)return
    const left=x??el.clientWidth/2,top=y??el.clientHeight/2
    anchor.current={x:(el.scrollLeft+left)/el.scrollWidth,y:(el.scrollTop+top)/el.scrollHeight,left,top}
    setZoom(next)
  }
  useLayoutEffect(()=>{
    const el=pane.current!, point=anchor.current
    if(!point)return
    el.scrollLeft=point.x*el.scrollWidth-point.left
    el.scrollTop=point.y*el.scrollHeight-point.top
    anchor.current=undefined
  },[zoom])
  useEffect(()=>{
    const el=pane.current!
    function wheel(e:WheelEvent){
      if(!e.ctrlKey)return
      e.preventDefault()
      const box=el.getBoundingClientRect()
      scale(zoom+(e.deltaY<0?10:-10),e.clientX-box.left,e.clientY-box.top)
    }
    el.addEventListener('wheel',wheel,{passive:false})
    return ()=>el.removeEventListener('wheel',wheel)
  },[zoom])
  useLayoutEffect(()=>{
    const el=pane.current!
    function center(){
      const mark=el.querySelector('mark')
      if(!mark)return
      const box=mark.getBoundingClientRect(),outer=el.getBoundingClientRect()
      el.scrollTop+=box.top-outer.top-el.clientHeight*.4
      el.scrollLeft+=box.left+box.width/2-outer.left-el.clientWidth/2
    }
    center()
    const observer=new ResizeObserver(center)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[hit,jump,wide,plain])
  return <section className="plan-source" aria-label="문서 원문" data-wide={wide}
    data-handles-escape={wide || finding} onKeyDown={e=>{
      if(e.key!=='Escape'||e.nativeEvent.isComposing)return
      if(finding)backToEvidence()
      else if(wide)setWide(false)
    }}>
    <header>
      <WorkIcon name="file" size={17}/><strong title={filename}>{filename || '붙여넣은 원문'}</strong>
      {source?.pdf && !failed && <button onClick={()=>{setResult(0);setPlain(!plain)}}>{plain?'PDF 보기':'본문 보기'}</button>}
      <button title="원문 검색" aria-label="원문 검색" aria-pressed={finding} onClick={()=>finding?backToEvidence():setFinding(true)}><WorkIcon name="search" size={16}/></button>
      <button className="source-wide" aria-label={wide?'나란히 보기':'크게 보기'} title={wide?'나란히 보기':'크게 보기'} aria-pressed={wide} onClick={()=>setWide(!wide)}><WorkIcon name={wide?'shrink':'expand'} size={16}/></button>
      {!wide && <button className="plan-toggle" aria-expanded="true" title="원문 접기" aria-label="원문 접기" onClick={collapse}><WorkIcon name="chevronLeft" size={16}/><span>원문 접기</span></button>}
    </header>
    {finding && <div className="plan-query source-query">
      <WorkIcon name="search" size={16}/>
      <input aria-label="원문 검색어" placeholder="원문에서 찾기" autoFocus value={search} onChange={e=>{setResult(0);setSearch(e.target.value)}}
        onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing){e.preventDefault();turn(e.shiftKey?-1:1)}}}/>
      <span aria-live="polite">{searching?(results.length?(result+1)+' / '+results.length:'결과 없음'):''}</span>
      <button aria-label="이전 검색 결과" disabled={!results.length} onClick={()=>turn(-1)}><WorkIcon name="chevronUp" size={15}/></button>
      <button aria-label="다음 검색 결과" disabled={!results.length} onClick={()=>turn(1)}><WorkIcon name="chevronDown" size={15}/></button>
      <button aria-label="원문 검색 닫기" onClick={backToEvidence}><WorkIcon name="close" size={16}/></button>
    </div>}
    <div className="plan-paper" ref={pane} tabIndex={0} aria-label="원문 읽기" data-pdf={!plain}
      onScroll={e=>{
        const el=e.currentTarget
        if(plain)return
        let i=0
        while(i+1<el.children.length && (el.children[i+1] as HTMLElement).offsetTop<=el.scrollTop+el.clientHeight*.45)i++
        setPage(i)
      }}
      onPointerDown={e=>{
        const el=e.currentTarget
        if(plain || e.button!==0 || e.target===el)return
        el.setPointerCapture(e.pointerId)
        drag.current={x:e.clientX+el.scrollLeft,y:e.clientY+el.scrollTop}
      }}
      onPointerMove={e=>{
        if(!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId))return
        e.currentTarget.scrollTo(drag.current.x-e.clientX,drag.current.y-e.clientY)
      }} onLostPointerCapture={()=>{drag.current=undefined}}>
      {plain?<div className="plan-text" style={{fontSize:zoom*.15}}>
        {hit?<>{text.slice(0,hit.start)}<mark>{text.slice(hit.start,hit.end)}</mark>{text.slice(hit.end)}</>:text}
      </div>:source!.pages.map((sheet,i)=><div key={i} className="plan-pdf" data-page={i+1} style={{width:zoom+'%',aspectRatio:sheet.ratio}}>
        {pdf && <PdfSheet pdf={pdf} page={i} fail={fail}/>}
        {hit?.page===i && sheet.runs.filter(run=>run.start<hit.end && run.end>hit.start).map(run=>
          <mark key={run.start} style={{left:run.x*100+'%',top:run.y*100+'%',width:run.width*100+'%',height:run.height*100+'%'}}/>)}
      </div>)}
    </div>
    <div className="plan-tools">
      {!plain && <div className="source-controls">
        <button aria-label="이전 쪽" disabled={pages.length===1} onClick={()=>goToPage((page+pages.length-1)%pages.length)}><WorkIcon name="chevronLeft" size={17}/></button>
        <button className="source-page" disabled={pages.length===1} title={page===pages.length-1?'첫 쪽으로 이동':'다음 쪽으로 이동'}
          onClick={()=>goToPage((page+1)%pages.length)}>{page+1} / {pages.length}쪽</button>
        <button aria-label="다음 쪽" disabled={pages.length===1} onClick={()=>goToPage((page+1)%pages.length)}><WorkIcon name="chevronRight" size={17}/></button>
      </div>}
      {evidence?<button className="source-jump" title={row.evidence || row.title} onClick={backToEvidence}>
        <WorkIcon name="pin" size={15}/>{evidence.exact?'근거로 이동':'관련 문구로 이동'}</button>:<small>{empty?'원문 보기':'근거 위치 확인 필요'}</small>}
      <div className="source-controls">
        <button title="축소" aria-label="축소" disabled={zoom<=80} onClick={()=>scale(zoom-10)}>−</button>
        <select aria-label="원문 배율" title="Ctrl + 마우스 휠로 확대 및 축소" value={zoom} onChange={e=>scale(Number(e.target.value))}>
          {[...new Set([80,90,100,120,150,175,200,250,zoom])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n===100?'폭 맞춤':n+'%'}</option>)}
        </select>
        <button title="확대" aria-label="확대" disabled={zoom>=250} onClick={()=>scale(zoom+10)}><WorkIcon name="plus" size={17}/></button>
      </div>
    </div>
  </section>
}
