import { useEffect, useId, useState, type ReactNode } from 'react'
import { EditorContent, Node, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { TextStyle, Color, FontSize, FontFamily } from '@tiptap/extension-text-style'
import type { RichNode } from '../../shared/school'
import type { MessageComposeAsset } from '../../shared/types'
import { MESSAGE_FONTS, photoWidth } from '../../shared/message-rich'
import { WorkIcon } from './work-icons'
import { MessageEmoticonPicker } from './MessageEmoticonPicker'
import { MessageTablePicker } from './MessageTablePicker'

const MailTableRow = TableRow.extend({
  addAttributes() {
    return { ...this.parent?.(), height: {
      default: null,
      parseHTML: element => photoWidth(element.getAttribute('height')) || null,
      renderHTML: attrs => photoWidth(attrs.height) ? { height: attrs.height, style: `height:${attrs.height}px` } : {}
    } }
  }
})
const MailImage = Image.extend({
  addAttributes() { return { ...this.parent?.(), fileId: { default: null, parseHTML: element => element.dataset.forwardAsset } } },
  parseHTML() { return [{ tag: 'img[data-forward-asset]:not([data-forward-emoticon])' }] }
}).configure({
  allowBase64: true,
  HTMLAttributes: { title: '오른쪽 아래 모서리를 끌어 사진 크기 조절' },
  resize: { enabled: true, directions: ['bottom-right'], alwaysPreserveAspectRatio: true, minWidth: 24, minHeight: 16 }
})
const MailEmoticon = Node.create({
  name: 'emoticon', inline: true, group: 'inline', atom: true,
  addAttributes() { return { src: { default: null }, alt: { default: '이모티콘' }, fileId: { default: null, rendered: false, parseHTML: element => element.dataset.forwardAsset } } },
  parseHTML() { return [{ tag: 'img[data-forward-asset][data-forward-emoticon]' }] },
  renderHTML({ HTMLAttributes }) { return ['img', { ...HTMLAttributes, class: 'message-inline-emoticon' }] },
  renderText() { return '[이모티콘]' }
})
function stored(node: RichNode): RichNode {
  if (node.type === 'image' || node.type === 'emoticon') {
    const attrs = { fileId: node.attrs?.fileId, alt: node.attrs?.alt }
    const width = node.type === 'image' && Math.round(Number(node.attrs?.width))
    return { type: node.type, attrs: width ? { ...attrs, width } : attrs }
  }
  return { ...node, ...(node.content ? { content: node.content.map(stored) } : {}) }
}
export function MessageRichEditor({ mailboxId, disabled, focusBody, initialContent, onChange, onImage, onFile, onEmoticon }: {
  mailboxId: string
  initialContent?: RichNode | string
  focusBody: boolean
  onFile: () => void
  disabled: boolean; onChange: (text: string, doc: RichNode) => void; onImage: (images?: File[]) => Promise<MessageComposeAsset[]>
  onEmoticon: (id: string) => Promise<MessageComposeAsset[]>
}): React.JSX.Element {
  const [, redraw] = useState(0)
  const [formatOpen, setFormatOpen] = useState(false)
  const formatId = useId()
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false, code: false, codeBlock: false, heading: false }), TextStyle, Color, FontSize, FontFamily, MailImage, MailEmoticon,
      Table.configure({ resizable: true, cellMinWidth: 80 }), MailTableRow, TableCell, TableHeader],
    content: initialContent || '<p></p>',
    autofocus: focusBody ? 'end' : false,
    editorProps: { attributes: { role: 'textbox', 'aria-label': '쪽지 내용', 'aria-multiline': 'true', 'data-placeholder': '쪽지 내용을 입력하세요.' },
      handlePaste: (_view, event) => {
        const plain = event.clipboardData?.getData('text/plain')
        if (plain) { event.preventDefault(); editor?.commands.insertContent(plain.split(/\r?\n/).map(text => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }))); return true }
        return Boolean(event.clipboardData?.files.length)
      }
    },
    onCreate: ({ editor }) => {
      if (typeof initialContent === 'string') onChange(editor.getText(), stored(editor.getJSON() as RichNode))
    },
    onUpdate: ({ editor }) => { onChange(editor.getText(), stored(editor.getJSON() as RichNode)); redraw(n => n + 1) },
    onSelectionUpdate: () => redraw(n => n + 1),
    onTransaction: ({ transaction }) => { if (transaction.storedMarksSet && !transaction.docChanged) redraw(n => n + 1) }
  })
  useEffect(() => {
    if (editor && editor.isEditable !== !disabled) editor.setEditable(!disabled)
  }, [editor, disabled])
  async function insertPhoto(images?: File[]): Promise<void> {
    if (!editor || disabled) return
    const { from, to } = editor.state.selection
    const files = await onImage(images)
    if (!files.length || editor.isDestroyed) return
    editor.chain().focus().insertContentAt({ from, to }, files.flatMap(file => [
      { type: 'image', attrs: { src: file.dataUrl, fileId: file.id, alt: file.name } }, { type: 'paragraph' }
    ])).run()
  }
  if (!editor) return <div className="message-rich-loading">편집기를 준비하고 있습니다…</div>
  async function insertEmoticon(id: string): Promise<boolean> {
    if (!editor) return false
    const { from, to } = editor.state.selection
    const [asset] = await onEmoticon(id)
    if (!asset || editor.isDestroyed) return false
    return editor.chain().insertContentAt({ from, to }, {
      type: 'emoticon', attrs: { src: asset.dataUrl, fileId: asset.id, alt: asset.name }
    }).focus().run()
  }
  const textColor: string = editor.getAttributes('textStyle').color || ''
  const inTable = editor.isActive('table')
  const button = (label: string, active: boolean, action: () => void, icon: ReactNode = label) => <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={action}>{icon}</button>
  return <div className="message-rich-editor">
    <div className="message-rich-toolbar" role="group" aria-label="쪽지 작성 도구">
      <button type="button" className="message-format-toggle" aria-expanded={formatOpen} aria-controls={formatId} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => setFormatOpen(open => !open)}><WorkIcon name="type" size={16}/>서식<WorkIcon name="chevronDown" size={11}/></button>
      <span className="message-toolbar-divider" />
      <MessageTablePicker disabled={disabled} onInsert={(rows, cols) => editor.chain().focus().insertTable({ rows, cols, withHeaderRow: false }).run()}/>
      <button type="button" className="message-photo-button" disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => void insertPhoto()}><WorkIcon name="image" size={16}/>사진 넣기</button>
      <MessageEmoticonPicker mailboxId={mailboxId} disabled={disabled} onSelect={insertEmoticon} />
      <button type="button" className="message-file-button" disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={onFile}><WorkIcon name="paperclip" size={16}/>파일 첨부</button>
      <div className="message-edit-history">
        <button type="button" aria-label="실행 취소" title="실행 취소" disabled={disabled || !editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}><WorkIcon name="undo" size={16}/></button>
        <button type="button" aria-label="다시 실행" title="다시 실행" disabled={disabled || !editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}><WorkIcon name="redo" size={16}/></button>
      </div>
    </div>
    <div id={formatId} hidden={!formatOpen} className="message-format-panel" role="group" aria-label="글자 서식">
      <select aria-label="글꼴" disabled={disabled} value={editor.getAttributes('textStyle').fontFamily || '맑은 고딕'} onChange={e => editor.chain().focus().setFontFamily(e.target.value).run()}>{MESSAGE_FONTS.map(font => <option key={font}>{font}</option>)}</select>
      <select aria-label="글자 크기" disabled={disabled} value={editor.getAttributes('textStyle').fontSize || '14px'} onChange={e => editor.chain().focus().setFontSize(e.target.value).run()}>{[12,14,16,18,20,24,28,32].map(size => <option key={size} value={`${size}px`}>{size}</option>)}</select>
      <span className="message-toolbar-divider" />
      {button('굵게', editor.isActive('bold'), () => editor.chain().focus().toggleBold().run(), <b>B</b>)}
      {button('기울임', editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run(), <i>I</i>)}
      {button('밑줄', editor.isActive('underline'), () => editor.chain().focus().toggleUnderline().run(), <u>U</u>)}
      {button('취소선', editor.isActive('strike'), () => editor.chain().focus().toggleStrike().run(), <s>S</s>)}
      <label className="message-text-color" title="글자 색상 선택">
        <span aria-hidden="true">A</span>
        <input type="color" aria-label="글자 색상" disabled={disabled} value={textColor || '#222222'}
          onChange={event => editor.commands.setColor(event.target.value)} />
      </label>
      {textColor && button('기본 글자색으로 되돌리기', false, () => editor.chain().focus().unsetColor().run(), '기본색')}
      {button('서식 지우기', false, () => editor.chain().focus().unsetAllMarks().clearNodes().run(), '서식 지우기')}
    </div>
    {inTable && <div className="message-format-panel message-table-tools" role="group" aria-label="표 편집">
      <div className="table-axis-tools" role="group" aria-label="행 편집"><span>행</span>
        {button('행 추가', false, () => editor.chain().focus().addRowAfter().run(), '+')}
        {button('행 삭제', false, () => editor.chain().focus().deleteRow().run(), '−')}
      </div>
      <div className="table-axis-tools" role="group" aria-label="열 편집"><span>열</span>
        {button('열 추가', false, () => editor.chain().focus().addColumnAfter().run(), '+')}
        {button('열 삭제', false, () => editor.chain().focus().deleteColumn().run(), '−')}
      </div>
      <label>행 높이 <select disabled={disabled} value={editor.getAttributes('tableRow').height || 0} onChange={e => editor.chain().focus().updateAttributes('tableRow', { height: Number(e.target.value) || null }).run()}>
        <option value={0}>자동</option>{[32, 48, 64, 96, 128].map(n => <option key={n} value={n}>{n}px</option>)}
      </select></label>
      <button className="table-remove" aria-label="표 삭제" title="표 삭제" type="button" disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().deleteTable().run()}><WorkIcon name="trash" size={15}/></button>
    </div>}
    <EditorContent editor={editor} className="message-rich-content" onPasteCapture={event => {
      const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
      if (!images.length) return
      event.preventDefault()
      event.stopPropagation()
      void insertPhoto(images)
    }} />
  </div>
}
