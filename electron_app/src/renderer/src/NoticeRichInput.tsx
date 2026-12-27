import { useEffect, useState, type ReactNode } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { TextStyle, Color, FontSize, FontFamily } from '@tiptap/extension-text-style'
import type { RichNode, ChannelFile } from '../../shared/school'
import { noticeImageIds } from './NoticeRichEditor'

const NoticeImage = Image.extend({
  addAttributes() { return { ...this.parent?.(), fileId: { default: null } } },
  parseHTML() { return [] } // Images must come from the authenticated photo picker.
}).configure({allowBase64:true})

function storedDocument(node: RichNode, inlineImages = false): RichNode {
  if(node.type === 'image') return {type:'image',attrs:{...(inlineImages?{src:node.attrs?.src}:{}),fileId:node.attrs?.fileId,alt:node.attrs?.alt || '본문 사진'}}
  return {...node,...(node.content ? {content:node.content.map(child=>storedDocument(child,inlineImages))} : {})}
}
const colors = [['기본','#37352f'],['빨강','#c43d3d'],['주황','#a65f16'],['초록','#267348'],['파랑','#2563b0'],['보라','#6844a5']] as const
export default function NoticeRichInput({ disabled, onChange, onImage, initialDoc, initialText = '', label = '공지 내용', placeholder = '내용을 입력하세요. 글을 선택해 서식을 바꾸거나, 커서 위치에 사진을 넣을 수 있어요.', inlineImages = false }: {initialDoc?: RichNode | null; initialText?: string; label?: string; placeholder?: string; inlineImages?: boolean; disabled: boolean; onChange:(text:string,doc:RichNode)=>void; onImage:()=>Promise<{file:ChannelFile;dataUrl:string}|null>}): React.JSX.Element {
  const [, redraw] = useState(0)
  const editor=useEditor({
    extensions:[StarterKit.configure({link:false,code:false,codeBlock:false,heading:{levels:[1,2,3]}}),TextStyle,Color,FontSize,FontFamily,NoticeImage],
    content:initialDoc || {type:'doc',content:initialText.split(/\r?\n/).map(text=>({type:'paragraph',content:text?[{type:'text',text}]:[]}))},
    editorProps:{attributes:{'aria-label':label,'role':'textbox','aria-multiline':'true','data-placeholder':placeholder},
      handlePaste:(_view,event)=> { const plain=event.clipboardData?.getData('text/plain'); if(plain) { event.preventDefault(); editor?.commands.insertContent(plain.split(/\r?\n/).map(text=>({type:'paragraph',content:text?[{type:'text',text}]:[]}))); return true } return false }
    },
    onUpdate:({editor})=>{const doc=storedDocument(editor.getJSON() as RichNode,inlineImages); onChange(editor.getText().trim() ? editor.getText() : (noticeImageIds(doc).length?'[사진]':''),doc);redraw(n=>n+1)},
    onSelectionUpdate:()=>redraw(n=>n+1)
  })
  useEffect(()=>{editor?.setEditable(!disabled,false)},[editor,disabled])
  async function insertImage(): Promise<void> {
    if(!editor)return
    const position=editor.state.selection.from
    const result=await onImage()
    if(!result || editor.isDestroyed)return
    editor.chain().focus().insertContentAt(Math.min(position,editor.state.doc.content.size),[{type:'image',attrs:{src:result.dataUrl,fileId:result.file.id,alt:result.file.name}},{type:'paragraph'}]).run()
  }
  if(!editor)return <p>편집기 준비 중…</p>
  const button=(label:string,active:boolean,action:()=>void,children:ReactNode=label)=><button type="button" aria-label={label} title={label} aria-pressed={active} disabled={disabled} onMouseDown={e=>e.preventDefault()} onClick={action}>{children}</button>
  return <div className="notice-rich-editor">
    <div className="notice-rich-toolbar" role="group" aria-label="본문 서식">
      <select aria-label="글꼴" disabled={disabled} value={editor.getAttributes('textStyle').fontFamily || '맑은 고딕'} onChange={e=>editor.chain().focus().setFontFamily(e.target.value).run()}>{['맑은 고딕','굴림','돋움','바탕','궁서','Arial','Georgia','Verdana'].map(font=><option key={font}>{font}</option>)}</select>
      <select aria-label="글자 크기" disabled={disabled} value={editor.getAttributes('textStyle').fontSize || '16px'} onChange={e=>editor.chain().focus().setFontSize(e.target.value).run()}>{[12,14,16,18,24,32].map(size=><option value={`${size}px`} key={size}>{size}px</option>)}</select>
      {button('굵게',editor.isActive('bold'),()=>editor.chain().focus().toggleBold().run(),<b>가</b>)}
      {button('기울임',editor.isActive('italic'),()=>editor.chain().focus().toggleItalic().run(),<i>가</i>)}
      {button('밑줄',editor.isActive('underline'),()=>editor.chain().focus().toggleUnderline().run(),<u>가</u>)}
      <select aria-label="글자 색상" disabled={disabled} value={editor.getAttributes('textStyle').color || ''} onChange={e=>e.target.value?editor.chain().focus().setColor(e.target.value).run():editor.chain().focus().unsetColor().run()}><option value="">기본 색상</option>{colors.slice(1).map(([label,color])=><option value={color} key={color}>{label}</option>)}</select>
      {button('글머리 목록',editor.isActive('bulletList'),()=>editor.chain().focus().toggleBulletList().run(),'• 목록')}
      {button('번호 목록',editor.isActive('orderedList'),()=>editor.chain().focus().toggleOrderedList().run(),'1. 목록')}
      <button type="button" disabled={disabled} onMouseDown={e=>e.preventDefault()} onClick={()=>void insertImage()}>＋ 사진</button>
      <button type="button" aria-label="서식 지우기" disabled={disabled} onMouseDown={e=>e.preventDefault()} onClick={()=>editor.chain().focus().unsetAllMarks().clearNodes().run()}>서식 지우기</button>
      <button type="button" aria-label="실행 취소" disabled={disabled || !editor.can().undo()} onClick={()=>editor.chain().focus().undo().run()}>↶</button>
      <button type="button" aria-label="다시 실행" disabled={disabled || !editor.can().redo()} onClick={()=>editor.chain().focus().redo().run()}>↷</button>
    </div>
    <EditorContent editor={editor} className="notice-rich-content"/>
    <p className="notice-rich-help">사진을 선택한 뒤 Delete로 지울 수 있어요. {inlineImages?'본문 사진 최대 5개.':'사진·첨부파일 합계 최대 5개.'}</p>
  </div>
}
