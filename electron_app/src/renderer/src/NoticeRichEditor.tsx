import { lazy, Suspense, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import type { RichNode } from '../../shared/school'
import './notice-rich.css'

const NoticeRichInput = lazy(() => import('./NoticeRichInput'))

export function NoticeRichEditor(props: ComponentProps<typeof NoticeRichInput>): React.JSX.Element {
  return <Suspense fallback={<p>편집기 준비 중…</p>}><NoticeRichInput {...props}/></Suspense>
}

export function noticeImageIds(node: RichNode | null): string[] {
  return node?.type === 'image' ? [String(node.attrs?.fileId || '')] : (node?.content || []).flatMap(noticeImageIds)
}
function InlinePhoto({id,alt}:{id:string;alt:string}): React.JSX.Element {
  const [src,setSrc]=useState(''),[error,setError]=useState(''),[retry,setRetry]=useState(0)
  useEffect(()=>{let active=true;setSrc('');setError('');void window.coolcalendar.school.noticeImage(id).then(value=>{if(active)setSrc(value)}).catch(()=>{if(active)setError('사진을 불러오지 못했습니다.')});return()=>{active=false}},[id,retry])
  return src?<img src={src} alt={alt} loading="lazy"/>:<span className="notice-photo-placeholder">{error || '사진 불러오는 중…'}{error && <button type="button" onClick={()=>setRetry(n=>n+1)}>다시 시도</button>}</span>
}
export function NoticeRichBody({doc}:{doc:RichNode}): React.JSX.Element {
  function render(node:RichNode,key:number):ReactNode {
    if(node.type==='text') { let text:ReactNode=node.text; for(const mark of node.marks || []) {if(mark.type==='bold')text=<strong>{text}</strong>;else if(mark.type==='italic')text=<em>{text}</em>;else if(mark.type==='underline')text=<u>{text}</u>;else if(mark.type==='strike')text=<s>{text}</s>;else if(mark.type==='textStyle')text=<span style={{color:String(mark.attrs?.color || '') || undefined,fontSize:String(mark.attrs?.fontSize || '') || undefined,fontFamily:String(mark.attrs?.fontFamily || '') || undefined}}>{text}</span>}return <span key={key}>{text}</span> }
    const children=node.content?.map(render)
    switch(node.type) {
      case 'image':if(typeof node.attrs?.src==='string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(node.attrs.src))return <img key={key} src={node.attrs.src} alt={String(node.attrs?.alt || '본문 사진')}/>;return <InlinePhoto key={key} id={String(node.attrs?.fileId)} alt={String(node.attrs?.alt || '본문 사진')}/>
      case 'paragraph':return <p key={key}>{children?.length?children:<br/>}</p>
      case 'heading':return node.attrs?.level===1?<h1 key={key}>{children}</h1>:node.attrs?.level===2?<h2 key={key}>{children}</h2>:<h3 key={key}>{children}</h3>
      case 'bulletList':return <ul key={key}>{children}</ul>
      case 'orderedList':return <ol key={key}>{children}</ol>
      case 'listItem':return <li key={key}>{children}</li>
      case 'blockquote':return <blockquote key={key}>{children}</blockquote>
      case 'hardBreak':return <br key={key}/>
      case 'horizontalRule':return <hr key={key}/>
      default:return <span key={key}>{children}</span>
    }
  }
  return <div className="notice-rich-content notice-rich-published">{doc.content?.map(render)}</div>
}
