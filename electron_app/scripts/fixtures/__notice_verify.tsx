import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {NoticeRichEditor,NoticeRichBody} from './src/NoticeRichEditor'
import './src/styles.css'
import './src/school-hub.css'
import './src/select.css'
const canvas=document.createElement('canvas');canvas.width=480;canvas.height=140
const ctx=canvas.getContext('2d')!;ctx.fillStyle='#e8e0f5';ctx.fillRect(0,0,480,140);ctx.fillStyle='#6844a5';ctx.font='22px sans-serif';ctx.fillText('사진 삽입 테스트',150,78)
const png=canvas.toDataURL('image/png')
window.coolcalendar={school:{noticeImage:async()=>png}} as any
function Demo(){const [doc,setDoc]=useState<any>(null);return <main style={{padding:24,maxWidth:850}}><h2>공지 편집 검증</h2><NoticeRichEditor disabled={false} onImage={async()=>({file:{id:'11111111-1111-4111-8111-111111111111',name:'사진.png',size:68,createdAt:''},dataUrl:png})} onChange={(text,doc)=>{(window as any).noticeDoc=doc;setDoc(doc)}}/>{doc&&<><h2>저장 형식으로 읽기</h2><NoticeRichBody doc={doc}/></>}</main>}
createRoot(document.getElementById('root')!).render(<Demo/> )
