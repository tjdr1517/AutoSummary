import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import Image from '@tiptap/extension-image'
import StarterKit from '@tiptap/starter-kit'
import { schoolPhotoName } from '../../shared/school-notes'
import { AttachmentImage } from './AttachmentImage'
import type { NotePage, NoteSummary, SchoolNote } from '../../shared/school-notes'
import type { PendingTaskFile, SchoolSnapshot } from '../../shared/school'
import { Modal } from './components'
import { InboxLayout, InboxSearch, OpenReaderButton, SideReaderActions } from './MailWindows'
import { useInboxNavigation } from './use-inbox-navigation'
import { ReceivedMessageRecipients } from './ReceivedMessageRecipients'
import { ReceiptTabs } from './ReceiptTabs'
import { DirectoryPanel } from './DirectoryPanel'
import { useSchoolRoster } from './SchoolDirectory'
import { filterRecipients, recipientIndex } from './message-recipients'
import { RecipientRoleSelector, RecipientStar, RecipientViews, recipientEmptyText, useRecipientTools } from './RecipientTools'
import { WindowedRows } from './WindowedRows'
import { useScrollPages, useSearchTerm } from './use-scroll-pages'
import { WorkIcon } from './work-icons'
import { schoolError } from './school-hooks'
import './school-notes.css'

const date = (value: string) => new Date(value).toLocaleString('ko-KR',{dateStyle:'short',timeStyle:'short'})
const request: typeof window.coolcalendar.school.request = (action,input) => window.coolcalendar.school.request(action,input)

function mergeNotes(rows:NoteSummary[], page:NoteSummary[]):NoteSummary[] {
  return [...new Map([...rows,...page].map(row=>[row.id,row])).values()]
}
const schoolNoteKey = (row:NoteSummary) => row.id
const schoolReaderKey = (row:NoteSummary) => 'school-' + row.id

export function SchoolNotes({data,online,refresh,compose,closeCompose,startCompose,openWindow,popup,lastRead,onRead}:{
  data:SchoolSnapshot; online:boolean; refresh:()=>Promise<unknown>; compose?:boolean; closeCompose?:()=>void; startCompose?:()=>void
  openWindow:(id:string,title:string,replace?:string)=>void
  lastRead?:string; onRead:(id:string)=>void
  popup?:{ id:string|null; windowId:string; docked:boolean; archive:()=>void; full:()=>void; writing:boolean; write:(note:SchoolNote|null,recipients?:string[])=>void }
}): React.JSX.Element {
  const [box,setBox] = useState<'inbox'|'sent'>('inbox')
  const [query,setQuery] = useState('')
  const term = useSearchTerm(query)
  const [detail,setDetail] = useState<SchoolNote|null>(null), [reply,setReply] = useState<SchoolNote|null>(null)
  const [notice,setNotice] = useState(''), [error,setError] = useState(''), [busy,setBusy] = useState(false)
  const current = useRef(0)
  useEffect(() => () => { current.current++ }, [])
  const writable = online && data.organization?.noteMode === 'school' && (!data.organization.readOnly || data.user.role === 'admin')
  const stats = data.schoolNotes
  const readerId = popup?.id
  useEffect(() => {
    if (online && readerId) void open(readerId)
  }, [readerId,online])
  const loadNotes = useCallback(async (before?:number) => {
    const page = await request<NotePage>('school-notes',{box,q:term,before})
    return { rows:page.rows, next:page.more ? page.rows.at(-1)?.seq : undefined }
  }, [box,term,stats?.[box]])
  const feed = useScrollPages<NoteSummary,number>(loadNotes, online && !readerId, mergeNotes)
  const docked = !!popup?.docked && !readerId
  const { selected, selectedIndex, select, clear } = useInboxNavigation(feed, schoolReaderKey, docked, (row, replace) => {
    if (!online) return
    if (docked) void open(row.id)
    if (!docked || replace) openWindow(row.id,row.title,replace)
  })
  const closeReader = useCallback(() => {
    current.current++
    clear()
    setDetail(null)
  }, [clear])
  const inbox = !!popup && !readerId
  useLayoutEffect(() => { if (inbox) closeReader() }, [inbox,box,term,docked,closeReader])
  const { setRows } = feed
  useEffect(()=>{
    if (lastRead && box==='inbox' && !readerId) setRows(rows=>rows.map(row=>row.id===lastRead ? {...row,readAt:new Date().toISOString()} : row))
  },[lastRead,box,readerId,setRows])
  const directory = useMemo(()=>popup && !readerId && <SchoolNoteDirectory data={data} online={online}
    disabled={!writable || popup.writing} write={popup.write}/>,[data,online,writable,popup,readerId])
  function changeBox(next:'inbox'|'sent'): void {
    current.current++; setBox(next); setQuery(''); setDetail(null); setError('')
  }
  async function open(id:string): Promise<void> {
    const seq=++current.current
    setDetail(previous => previous?.id === id ? previous : null)
    setError(''); setNotice('')
    try {
      const note = await request<SchoolNote>('school-note',{id})
      if (seq !== current.current) return
      setDetail(note)
      if (note.sender !== data.user.id && !note.recipients[0]?.readAt && (!data.organization?.readOnly || data.user.role==='admin')) {
        await request('read-school-note',{id}); onRead(id); await refresh()
      }
    } catch(e) { if(seq===current.current) setError(schoolError(e)) }
  }
  async function download(udb=false): Promise<void> {
    setBusy(true); setError(''); setNotice('')
    try {
      type Counts = {added:number;skipped:number}
      const result = await request<{count:number;root:string;conversion?:{inbox:Counts;sent:Counts}}|null>(udb?'export-cool-udb':'export-school-notes')
      if (!result) return
      if (result.conversion) {
        const {inbox,sent} = result.conversion
        setNotice('열람용 UDB 생성 완료 · 추가 '+(inbox.added+sent.added)+'건 · 중복 '+(inbox.skipped+sent.skipped)+'건 · 젠투 호환 검증 전입니다. '+result.root)
      } else setNotice(result.count+'건과 첨부파일을 저장했습니다. '+result.root)
    } catch(e) { setError(schoolError(e)) }
    finally { setBusy(false) }
  }
  const write = (note:SchoolNote|null):void => {
    if (popup) { popup.write(note); return }
    setReply(note); startCompose?.()
  }
  const newNote = <button className={popup ? 'button primary small' : 'button primary'} disabled={!writable || popup?.writing} onClick={()=>write(null)}>{popup && <WorkIcon name="edit" size={16}/>}새 학교 쪽지</button>
  const article = <article key={detail?.id}>{detail ? <>
    <header><small>{date(detail.sentAt)} · 보낸 사람 {detail.senderName}</small>
      {docked && <SideReaderActions onOpen={()=>openWindow(detail.id,detail.title)} onClose={closeReader}/>}
      {!popup && <OpenReaderButton onClick={()=>openWindow(detail.id,detail.title)}/>}</header>
    <h2>{detail.title}</h2>
    {detail.addresses && detail.sender !== data.user.id && <ReceivedMessageRecipients
      recipients={detail.addresses.filter(r => !r.cc)} ccRecipients={detail.addresses.filter(r => r.cc)}/>}
    {detail.addresses && detail.sender === data.user.id && <div className="school-note-addresses">
      <div>받는 사람 · {detail.addresses.filter(r=>!r.cc).map(r=>r.name).join(', ')}</div>
      <div>참조 · {detail.addresses.filter(r=>r.cc).map(r=>r.name).join(', ')}</div>
    </div>}
    {detail.sender === data.user.id ? <details open><summary>읽음 확인 {detail.recipients.filter(r=>r.readAt).length} / {detail.recipients.length}</summary>
      <ReceiptTabs rows={detail.recipients} isRead={r => !!r.readAt}>
        {visible => visible.map(r => <div key={r.id}>{r.name} · {r.readAt ? date(r.readAt) : '미확인'}</div>)}
      </ReceiptTabs>
      <button className="cool-text-btn" disabled={!online} onClick={()=>void open(detail.id)}>읽음 확인 새로고침</button>
    </details> : <button className="button secondary" disabled={!writable || !data.users.some(u=>u.active && u.id===detail.sender)} onClick={()=>write(detail)}>답장</button>}
    <p>{detail.message.split(/(\[사진-[a-f0-9]{8}\.png\])/g).map((part, i) => {
      const photo = i % 2 && online && detail.files.find(file => file.name === part.slice(1,-1))
      return photo ? <AttachmentImage key={photo.id + i} source="note" id={photo.id} name={photo.name}/> : part
    })}</p>
    {detail.files.map(file=><button className="cool-text-btn" key={file.id} disabled={!online} onClick={()=>void request('download-note-file',{fileId:file.id,name:file.name}).catch(e=>setError(schoolError(e)))}>↓ {file.name} · {Math.ceil(file.size/1024)} KB</button>)}
  </> : <>
    {docked && <SideReaderActions onClose={closeReader}/>}
    <p>{readerId || docked ? error ? '쪽지를 열지 못했습니다.' : '쪽지를 불러오는 중…' : '목록에서 쪽지를 선택하세요.'}</p>
  </>}</article>
  const content = <div className="school-notes">
    {!popup && <header><h2>학교 쪽지</h2>
      <button className="button secondary" disabled={busy || !online} onClick={()=>void download()}>{busy?'저장 중…':'내 쪽지·파일 내보내기'}</button>
      <button className="button secondary" disabled={busy || !online} onClick={()=>void download(true)}>복귀용 UDB 만들기</button>
      {newNote}
    </header>}
    {!writable && <p className="school-control-caption">{!online?'학교 서버에 다시 연결해 주세요.':'현재 학교 쪽지는 조회만 가능합니다.'}</p>}
    {notice && <p className="school-control-success" role="status">{notice}</p>}
    {error && <p className="school-control-error" role="alert">{error}</p>}
    <div className="school-note-columns">
      {!readerId && <section>
        {!popup && <input type="search" aria-label="학교 쪽지 검색" placeholder="제목·본문·사람 검색" value={query} maxLength={100} onChange={e=>setQuery(e.target.value)}/>}
        <nav>{(['inbox','sent'] as const).map(k=><button key={k} aria-pressed={box===k} onClick={()=>changeBox(k)}>{k==='inbox'?'받은 쪽지':'보낸 쪽지'} {stats?.[k]}</button>)}
          {popup && <button type="button" className="popup-archive" title="기존 쪽지 보관함 열기" onClick={popup.archive}>
            <WorkIcon name="archive" size={15}/>기존 보관함</button>}
          {popup && <div className="popup-tools"><button title="새로고침" aria-label="학교 쪽지 새로고침" disabled={feed.loading} onClick={feed.reset}><WorkIcon name="refresh" size={16}/></button></div>}
        </nav>
        <div className="school-note-list message-list" ref={feed.list} aria-busy={feed.loading}>
          <WindowedRows kind="mail" items={feed.rows} itemKey={schoolNoteKey} estimate={84} pinnedIndex={selectedIndex}>
          {(row,index,measure)=><button key={row.id} ref={measure} data-index={index} disabled={!online} aria-pressed={popup ? selectedIndex===index : detail?.id===row.id}
            onClick={event=>{if(event.detail<2) popup ? select(row) : void open(row.id)}}
            onDoubleClick={popup ? undefined : ()=>openWindow(row.id,row.title)}
            title={popup ? undefined : '더블클릭하여 새 창으로 열기'}>
            <small>{date(row.sentAt)}{row.files?' · 첨부 '+row.files+'개':''}</small>
            <b>{box==='inbox' && !row.readAt && <i>새 글</i>}{row.title}</b><span>{row.peer}</span>
          </button>}
          </WindowedRows>
          {feed.error && <p role="alert">{schoolError(feed.error)}<button className="button secondary" onClick={feed.retry}>다시 시도</button></p>}
          {!feed.rows.length && !feed.error && !feed.loading && <p>{term?'검색 결과가 없습니다.':'표시할 쪽지가 없습니다.'}</p>}
          <div ref={feed.end} className="mail-load-end" role="status">{feed.loading && '조회 중…'}</div>
        </div>
      </section>}
      {(!popup || readerId) && article}
    </div>
    {compose && closeCompose && <NoteComposer data={data} writable={writable} reply={reply} close={()=>{setReply(null);closeCompose()}} sent={()=>{
      closeCompose();setReply(null);changeBox('sent');feed.reset();setNotice('학교 서버로 쪽지를 보냈습니다.');void refresh()
    }}/>}
  </div>
  if (!popup || readerId) return content
  return <InboxLayout windowId={popup.windowId} onFull={popup.full} compose={newNote} directory={directory}
    reader={docked && selected && <div className="school-notes"><div className="school-note-columns">{article}</div></div>} onCloseReader={closeReader}
    search={<InboxSearch school value={query} onChange={setQuery} pending={query.trim() !== term || feed.loading}/>}>{content}</InboxLayout>
}

function SchoolNoteDirectory({data,online,disabled,write}:{
  data:SchoolSnapshot; online:boolean; disabled:boolean; write:(note:null,recipients:string[])=>void
}) {
  const roster = useSchoolRoster(data,online)
  return <DirectoryPanel popup key={roster.key} directory={roster.directory} local={roster.local} disabled={disabled}
    onMessage={keys=>write(null, keys.map(k=>roster.users[k-1].id))}/>
}

const NoteImage = Image.extend({
  addAttributes() { return { ...this.parent?.(), fileId: { default: null, rendered: false } } },
  parseHTML() { return [] }
}).configure({ inline: true, allowBase64: true })

export function NoteComposer({data,writable,reply,close,sent,initialRecipients}:{data:SchoolSnapshot;writable:boolean;reply:SchoolNote|null;close:()=>void;sent:()=>void;initialRecipients?:string[]}): React.JSX.Element {
  const [id] = useState(()=>crypto.randomUUID())
  const [title,setTitle]=useState(reply ? ('답장 · '+reply.title).slice(0,200) : ''), [message,setMessage]=useState('')
  const [recipients,setRecipients]=useState<string[]>(reply ? [reply.sender] : initialRecipients ?? [])
  const [ccRecipients, setCcRecipients] = useState<string[]>([])
  const [cc, setCc] = useState(false)
  const active = cc ? ccRecipients : recipients
  const other = cc ? recipients : ccRecipients
  const setActive = cc ? setCcRecipients : setRecipients
  const [query,setQuery]=useState(''), [group,setGroup]=useState('')
  const [files,setFiles]=useState<PendingTaskFile[]>([]), [busy,setBusy]=useState(false), [error,setError]=useState('')
  const [discard,setDiscard]=useState(false)
  const [imageIds,setImageIds]=useState<string[]>([])
  const assets = useRef<string[]>([])
  const remaining = 5 - files.length - imageIds.length
  const editor = useEditor({
    extensions: [StarterKit.configure({
      heading:false, blockquote:false, bulletList:false, orderedList:false, listItem:false, listKeymap:false,
      horizontalRule:false, codeBlock:false, code:false, link:false, bold:false, italic:false, underline:false, strike:false
    }), NoteImage],
    editorProps: { attributes: { 'aria-label':'학교 쪽지 본문', 'aria-multiline':'true', role:'textbox' } },
    onUpdate: ({editor}) => {
      const ids = new Set<string>()
      setMessage(editor.getText({ blockSeparator:'\n', textSerializers:{
        image: ({node}) => {
          const id = node.attrs.fileId
          ids.add(id)
          return '[' + schoolPhotoName(id) + ']'
        }
      }}))
      setImageIds([...ids])
    }
  })
  useEffect(() => { editor?.setEditable(!busy, false) }, [busy, editor])
  useEffect(() => () => {
    if (assets.current.length) void window.coolcalendar.discardMessageAssets(assets.current)
  }, [])
  async function pastePhotos(images: File[]): Promise<void> {
    if (!editor || busy) return
    if (images.length > remaining) { setError('본문 사진과 첨부파일은 합계 5개까지 가능합니다.'); return }
    const {from,to} = editor.state.selection
    setBusy(true); setError('')
    try {
      const photos = await window.coolcalendar.chooseMessageAssets('image', images)
      const ids = photos.map(photo => photo.id)
      if (editor.isDestroyed) { await window.coolcalendar.discardMessageAssets(ids); return }
      // Retain removed photos until close so undo and redo can restore them.
      assets.current.push(...ids)
      editor.chain().focus().insertContentAt({from,to},photos.map(photo => ({
        type:'image', attrs:{src:photo.dataUrl, fileId:photo.id, alt:schoolPhotoName(photo.id)}
      }))).run()
    } catch (e) { setError(schoolError(e)) } finally { setBusy(false) }
  }
  const roster = useSchoolRoster(data, writable)
  const tools = useRecipientTools(roster.directory, roster.local)
  const index = useMemo(() => recipientIndex(roster.directory), [roster.directory])
  const matches = useMemo(() => {
    const department = group ? index.groups.find(g => g.name === group)?.id : undefined
    if (group && !department) return []
    const sections = filterRecipients(index, query, tools.view, roster.directory.shortcuts, department)
    const keys = new Set(sections.flatMap(section => section.visible.map(person => person.key)))
    return [...keys].map(key => ({ person: index.byKey.get(key)!, user: roster.users[key - 1] }))
  }, [group, index, query, tools.view, roster.directory, roster.users])
  const remove=(ids:string[]) => { void window.coolcalendar.school.discardTaskFiles(ids);setFiles(old=>old.filter(f=>!ids.includes(f.id))) }
  function cancel():void {
    if (busy) return
    if (!discard && (title || message || files.length || recipients.length || ccRecipients.length)) {setDiscard(true);return}
    remove(files.map(f=>f.id));close()
  }
  async function attach():Promise<void> {
    setBusy(true);setError('')
    try {
      const next=await window.coolcalendar.school.chooseTaskFiles(remaining)
      if ([...files,...next].reduce((n,f)=>n+f.size,0)>20*1024*1024) {
        remove(next.map(f=>f.id));setError('첨부파일 합계는 20 MB까지 가능합니다.');return
      }
      setFiles([...files,...next])
    } catch(e) {setError(schoolError(e))} finally {setBusy(false)}
  }
  async function submit():Promise<void> {
    if (busy || !writable) return
    if (ccRecipients.length && !data.capabilities?.noteCc) { setError('학교 서버에서 참조를 지원하지 않습니다.'); return }
    if (recipients.length + ccRecipients.length > 500) { setError('받는 사람과 참조는 합계 500명까지 가능합니다.'); return }
    if (remaining < 0) { setError('본문 사진과 첨부파일은 합계 5개까지 가능합니다.'); return }
    if (message.length > 30000) { setError('본문은 30,000자까지 보낼 수 있습니다.'); return }
    setBusy(true);setError('')
    try {
      await request('send-school-note',{id,title,message,recipients,ccRecipients,fileIds:files.map(f=>f.id),imageIds})
      roster.record([...recipients,...ccRecipients])
      sent()
    } catch(e) {setError(schoolError(e));setBusy(false)}
  }
  return <Modal title="학교 쪽지 쓰기" subtitle="교무.zip 학교 계정으로만 발송됩니다." onClose={()=>{if(discard)setDiscard(false);else cancel()}}>
    <form className="school-note-form" onSubmit={e=>{e.preventDefault();if(!discard && recipients.length && message.trim() && title.trim())void submit()}}>
      <fieldset disabled={busy}>
        {data.capabilities?.noteCc && <RecipientRoleSelector cc={cc} onChange={setCc} toCount={recipients.length} ccCount={ccRecipients.length}/>}
        <RecipientViews view={tools.view} error={tools.error} onChange={tools.setView}/>
        <div className="school-note-row"><input type="search" placeholder="이름·초성·부서 검색" aria-label="받는 사람 검색" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/>
          <select aria-label="받는 그룹" value={group} onChange={e=>setGroup(e.target.value)}><option value="">전체 교직원</option>{index.groups.map(g=><option key={g.id}>{g.name}</option>)}</select>
          <button type="button" className="button secondary" disabled={!matches.some(({user})=>!other.includes(user.id))} onClick={()=>setActive([...new Set([...active,...matches.map(({user})=>user.id).filter(id=>!other.includes(id))])])}>목록 선택</button>
          <button type="button" className="button secondary" onClick={()=>setActive([])}>전체 해제</button></div>
        <div className="school-note-options">{matches.map(({user, person})=><div className="recipient-line" key={user.id}>
          <label><input type="checkbox" disabled={other.includes(user.id)} checked={active.includes(user.id)} onChange={e=>setActive(e.target.checked?[...active,user.id]:active.filter(id=>id!==user.id))}/>{other.includes(user.id) && (cc ? '[받는 사람] ' : '[참조] ')}{user.name} · {user.department} @{user.username}</label>
          <RecipientStar person={person} favorite={tools.favorites.has(person.key)} save={roster.local.save}/>
        </div>)}
          {!matches.length && <small>{recipientEmptyText(tools.view, query || group, false)}</small>}
        </div>
        <small>받는 사람 {recipients.length}명 · {roster.users.filter(u=>recipients.includes(u.id)).map(u=>u.name).join(', ') || '한 명 이상 선택하세요'}
          {ccRecipients.length > 0 && <><br/>참조 {ccRecipients.length}명 · {roster.users.filter(u=>ccRecipients.includes(u.id)).map(u=>u.name).join(', ')}</>}
        </small>
        <input required aria-label="학교 쪽지 제목" maxLength={200} value={title} placeholder="제목" onChange={e=>setTitle(e.target.value)}/>
        <EditorContent editor={editor} className="school-note-editor" onPasteCapture={e=>{
          const images = Array.from(e.clipboardData.files).filter(file=>file.type.startsWith('image/'))
          if (!images.length) return
          e.preventDefault(); e.stopPropagation()
          void pastePhotos(images)
        }}/>
        <div className="school-note-row"><button type="button" className="button secondary" disabled={remaining<=0} onClick={()=>void attach()}>파일 첨부</button>
          <small>본문 사진과 첨부파일 합계 5개 · 20 MB</small>{files.map(f=><button type="button" className="cool-text-btn" key={f.id} onClick={()=>remove([f.id])}>{f.name} ×</button>)}</div>
      </fieldset>
      {error && <p className="school-control-error" role="alert">{error}</p>}
      <footer>{discard ? <><b>작성한 내용을 버릴까요?</b><button type="button" className="button secondary" onClick={()=>setDiscard(false)}>계속 작성</button><button type="button" className="button primary" onClick={cancel}>버리기</button></> :
        <><button type="button" className="button secondary" disabled={busy} onClick={cancel}>취소</button><button type="submit" className="button primary" disabled={busy || !writable || !recipients.length || !message.trim() || !title.trim()}>{busy?'처리 중…':'학교 쪽지 보내기'}</button></>}</footer>
    </form>
  </Modal>
}
