import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IMPORTANT_ARCHIVE, type ArchiveColor, type ArchiveFolderChange, type ArchiveIcon, type MessageArchiveFolder, type MessageArchiveSelection } from '../../shared/types'
import { Modal, Toast } from './components'
import { WorkIcon } from './work-icons'
import { schoolError } from './school-hooks'
import './message-archives.css'

const icons: Record<ArchiveIcon,string> = { archive:'보관함', star:'별', bookmark:'책갈피', calendar:'달력', tasks:'할 일', mail:'편지' }
const colors: Record<ArchiveColor,string> = { blue:'파랑', purple:'보라', green:'초록', orange:'주황', red:'빨강', gray:'회색' }
const defaultIcon = (folder?: MessageArchiveFolder): ArchiveIcon => folder?.icon ?? (folder?.id === IMPORTANT_ARCHIVE ? 'star' : 'archive')

export function FolderMark({ folder, size = 17 }: { folder?: MessageArchiveFolder; size?: number }) {
  return <span className="archive-mark" data-color={folder?.color ?? 'blue'}><WorkIcon name={defaultIcon(folder)} size={size}/></span>
}

// The main window's Modal owns a document-wide focus stack. A native dialog
// in the originating popup keeps focus and background isolation local to it.
function ArchiveDialog({ trigger, backButton, ...props }: {
  trigger?: HTMLButtonElement; title: string; subtitle?: string; size: 'small' | 'large'
  children: ReactNode; onClose: () => void; backButton?: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  useLayoutEffect(() => {
    const el = dialog.current
    if (!trigger || !el) return
    el.showModal()
    el.querySelector('h2')?.focus({ preventScroll: true })
    return () => {
      el.close()
      if (trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])
  if (!trigger) return <Modal {...props}/>
  const { title, subtitle, size, children, onClose } = props
  return createPortal(<dialog ref={dialog} className={`modal modal-${size} popup-archive-dialog`} role="dialog"
    aria-modal="true" aria-labelledby={titleId} aria-describedby={subtitle ? descriptionId : undefined}
    onCancel={event => { event.preventDefault(); onClose() }}
    onKeyDown={event => event.stopPropagation()}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose()
    }}>
    <header className="modal-head">
      {backButton}
      <div><h2 id={titleId} tabIndex={-1}>{title}</h2>{subtitle && <p id={descriptionId}>{subtitle}</p>}</div>
      <button type="button" className="icon-button" aria-label="닫기" onClick={onClose}><WorkIcon name="close" size={17}/></button>
    </header>
    {children}
  </dialog>, trigger.closest('.mail-surface') ?? trigger.ownerDocument.body)
}

export function MessageArchiveButton({ folders, savedIn, standalone, onSave }: {
  folders?: MessageArchiveFolder[]; savedIn: MessageArchiveFolder[]; standalone: boolean
  onSave: (selection: MessageArchiveSelection) => Promise<string>
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  const [notice, setNotice] = useState<{ body: HTMLElement; message: string } | null>(null)
  return <>
    <button type="button" aria-haspopup="dialog" disabled={!folders}
      className={`button secondary message-archive-trigger${savedIn.length ? ' filed' : ''}`}
      title={savedIn.length ? savedIn.map(folder => folder.name).join(', ') : '보관함 선택'}
      onClick={event => { setNotice(null); setTrigger(event.currentTarget) }}>
      <WorkIcon name="archive" size={16}/><span>{savedIn.length ? '보관됨' : '보관'}</span>
    </button>
    {trigger && folders && <MessageArchivePicker trigger={standalone ? trigger : undefined} folders={folders}
      selectedIds={savedIn.map(folder => folder.id)} onClose={() => setTrigger(null)}
      onSave={async selection => {
        const message = await onSave(selection)
        if (message && standalone) setNotice({body:trigger.ownerDocument.body, message})
      }}/>}
    {notice && createPortal(<Toast kind="success" message={notice.message} onClose={()=>setNotice(null)}/>,notice.body)}
  </>
}

function MessageArchivePicker({ trigger, folders, selectedIds, onClose, onSave }: {
  trigger?: HTMLButtonElement
  folders: MessageArchiveFolder[]
  selectedIds: string[]
  onClose: () => void
  onSave: (selection: MessageArchiveSelection) => Promise<void>
}): React.JSX.Element {
  const [previous] = useState(selectedIds)
  const [checked, setChecked] = useState(new Set(previous))
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changed = name !== null || checked.size !== previous.length || previous.some(id => !checked.has(id))
  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (busy || !changed) return
    setBusy(true)
    setError('')
    try { await onSave({ folderIds: [...checked], previous, newFolderName: name?.trim() }); onClose() }
    catch (reason) { setError(schoolError(reason)); setBusy(false) }
  }
  return <ArchiveDialog trigger={trigger} title="쪽지 보관" subtitle={trigger ? undefined : "선택한 보관함에 쪽지를 저장합니다. 다른 PC에서도 같은 계정으로 열어볼 수 있습니다."} size="small" onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={save} className="mail-archive-form">
      <fieldset disabled={busy} aria-label="보관함 선택">
        {folders.map(folder => <label className="mail-archive-option" key={folder.id}>
          <FolderMark folder={folder}/>
          <span>{folder.name}</span><input type="checkbox" checked={checked.has(folder.id)} onChange={event => {
            const next = new Set(checked)
            if (event.target.checked) next.add(folder.id)
            else next.delete(folder.id)
            setChecked(next)
          }}/>
        </label>)}
      </fieldset>
      {name === null ? <button type="button" className="mail-archive-new" disabled={busy} onClick={() => setName('')}><WorkIcon name="plus" size={15}/>새 보관함 만들기</button> :
        <div className="mail-archive-create"><label className="mail-archive-name">새 보관함 이름<input autoFocus maxLength={40} required value={name} disabled={busy} onChange={event => { setName(event.target.value); setError('') }} /></label>
          <button type="button" className="button secondary small" disabled={busy} onClick={() => { setName(null); setError('') }}>접기</button></div>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <footer className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>취소</button>
        <button type="submit" className="button primary" disabled={busy || !changed || (name !== null && !name.trim())}>{busy ? '저장 중…' : '저장'}</button></footer>
    </form>
  </ArchiveDialog>
}

type FolderDraft = { name: string; icon: ArchiveIcon; color: ArchiveColor; original?: MessageArchiveFolder }

export function ArchiveManager({ folders, initialId, onClose, onUpdate, trigger }: {
  trigger?: HTMLButtonElement
  folders: MessageArchiveFolder[]
  initialId: string | null
  onClose: () => void
  onUpdate: (change: ArchiveFolderChange) => Promise<MessageArchiveFolder[]>
}) {
  const [selectedId, setSelectedId] = useState(initialId)
  const [detail, setDetail] = useState(false)
  const [ordering, setOrdering] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, FolderDraft>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const listButton = useRef<HTMLButtonElement>(null)
  const errorId = useId()
  const creating = selectedId === 'new'
  const folder = creating ? undefined : folders.find(f => f.id === selectedId) ?? folders[0]
  const key = folder?.id ?? 'new'
  const draft = drafts[key] ?? { original:folder, name:folder?.name ?? '', icon:defaultIcon(folder), color:folder?.color ?? 'blue' }
  const original = draft.original
  const changed = draft.name.trim() !== (original?.name ?? '') || draft.icon !== defaultIcon(original) || draft.color !== (original?.color ?? 'blue')

  useLayoutEffect(() => {
    if (deleting) back.current?.focus()
    else if (detail && input.current?.getClientRects().length) {
      input.current.focus()
      input.current.select()
    }
  }, [detail, key, deleting])

  function select(id: string) {
    setSelectedId(id)
    setDetail(true)
    setDeleting(false)
    setError('')
    setNotice('')
  }

  function showList() {
    setDetail(false)
    setDeleting(false)
    requestAnimationFrame(() => listButton.current?.focus())
  }

  function patch(change: Partial<Pick<FolderDraft,'name' | 'icon' | 'color'>>) {
    setDrafts(current => ({...current,[key]:{...draft,...change}}))
    setError('')
    setNotice('')
  }

  async function move(index: number, step: number) {
    const previous = folders.map(f => f.id)
    const ids = previous.slice()
    const [moved] = ids.splice(index,1)
    ids.splice(index + step,0,moved)
    setBusy(true)
    setError('')
    setNotice('')
    try { await onUpdate({action:'order',previous,ids}) }
    catch (reason) { setError(schoolError(reason)) }
    finally { setBusy(false) }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || (!deleting && (!draft.name.trim() || !changed))) return
    const values = {name:draft.name.trim(),icon:draft.icon,color:draft.color}
    setBusy(true)
    setError('')
    try {
      let change: ArchiveFolderChange
      if (!original) change = {action:'create',...values}
      else if (deleting) change = {action:'delete',id:original.id,previousName:original.name}
      else change = {action:'edit',id:original.id,previousName:original.name,previousIcon:original.icon ?? null,previousColor:original.color ?? null,...values}
      const updated = await onUpdate(change)
      setDrafts(current => { const next = {...current}; delete next[key]; return next })
      if (creating) setSelectedId(updated.find(f => f.name === values.name.normalize('NFC'))?.id ?? updated[0].id)
      if (deleting) { setSelectedId(updated[0].id); showList() }
      setNotice(deleting ? '삭제했습니다.' : '저장했습니다.')
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy(false) }
  }

  const backButton = <button type="button" className="archive-back" aria-label="보관함 목록으로" title="보관함 목록으로" disabled={busy} onClick={showList}>
    <WorkIcon name="chevronLeft" size={trigger ? 19 : 15}/>{!trigger && '목록'}
  </button>
  return <ArchiveDialog trigger={trigger} title="보관함 관리" size="large" backButton={trigger && detail && backButton} onClose={() => { if (!busy) onClose() }}>
    <div className="archive-manager" data-detail={detail}>
      <aside className="archive-sidebar" aria-label="보관함 목록">
        <div className="archive-list-head"><strong>내 보관함 <span>{folders.length}</span></strong>
          {folders.length > 1 && <button type="button" disabled={busy} aria-pressed={ordering} onClick={() => setOrdering(!ordering)}>{ordering ? '완료' : '순서 변경'}</button>}
        </div>
        <ul>{folders.map((item,index) => <li key={item.id} data-current={item.id === key}>
          <button type="button" className="archive-row-edit" disabled={busy} aria-current={item.id === key || undefined} aria-label={item.name+' 수정'} onClick={() => select(item.id)}>
            <FolderMark folder={item}/><span>{item.name}</span><small>{item.items.length}</small>
            {trigger && !ordering && <WorkIcon name="chevronRight" size={15}/>}
          </button>
          {ordering && <div className="archive-order-buttons">{([-1,1] as const).map(step => <button type="button" key={step} className="icon-button" title={item.name+(step < 0 ? ' 위로 이동' : ' 아래로 이동')} disabled={busy || !folders[index+step]} onClick={() => void move(index,step)}><WorkIcon name={step < 0 ? 'chevronUp' : 'chevronDown'} size={14}/></button>)}</div>}
        </li>)}</ul>
        <div className="archive-manager-tools"><button ref={listButton} type="button" disabled={busy} onClick={() => select('new')}><WorkIcon name="plus" size={16}/>보관함 추가</button></div>
        {!detail && error && <p className="form-error" role="alert">{error}</p>}
      </aside>
      <form className="mail-archive-form archive-editor" onSubmit={submit}>
        <div className="archive-editor-body">
          {!trigger && backButton}
          <header className="archive-preview">
            <span className="archive-editor-icon" data-color={draft.color}><WorkIcon name={deleting ? 'trash' : draft.icon} size={24}/></span>
            <div><h3>{deleting ? '보관함을 삭제할까요?' : draft.name.trim() || '새 보관함'}</h3>
            <small>{creating ? '보관함 추가' : (key === IMPORTANT_ARCHIVE ? '기본 보관함 · ' : '')+'쪽지 '+folder?.items.length+'개'}</small></div>
          </header>
          {deleting ? <div className="archive-delete-summary"><strong>{original?.name}</strong><p>이 보관함의 보관 기록을 삭제합니다. 원본 쪽지와 다른 보관함의 쪽지는 유지됩니다.</p></div> : <>
            <label className="mail-archive-name"><span>보관함 이름</span><small className="archive-name-count">{draft.name.length} / 40</small>
              <input ref={input} required maxLength={40} value={draft.name} disabled={busy} placeholder="이름 입력" aria-describedby={error ? errorId : undefined} onChange={e => patch({name:e.target.value})}/>
            </label>
            <div className="archive-appearance">
              <fieldset disabled={busy}><legend>아이콘</legend>{(Object.keys(icons) as ArchiveIcon[]).map(icon => <button type="button" key={icon} aria-label={icons[icon]} title={icons[icon]} aria-pressed={draft.icon === icon} onClick={() => patch({icon})}><WorkIcon name={icon} size={19}/></button>)}</fieldset>
              <fieldset className="archive-colors" disabled={busy}><legend>색상</legend>{(Object.keys(colors) as ArchiveColor[]).map(color => <button type="button" key={color} aria-label={colors[color]} title={colors[color]} aria-pressed={draft.color === color} onClick={() => patch({color})}><span className="archive-swatch" data-color={color}>{draft.color === color && <WorkIcon name="check" size={14}/>}</span></button>)}</fieldset>
            </div>
          </>}
          {error && <p id={errorId} className="form-error" role="alert">{error}</p>}
        </div>
        <footer className="modal-actions">
          {!deleting && original && key !== IMPORTANT_ARCHIVE && <button type="button" className="button archive-remove" disabled={busy} onClick={() => { setDeleting(true); setError(''); setNotice('') }}><WorkIcon name="trash" size={15}/>삭제</button>}
          <span className="archive-status" role="status">{notice}</span>
          {deleting && <button ref={back} type="button" className="button secondary" disabled={busy} onClick={() => { setDeleting(false); setError('') }}>돌아가기</button>}
          <button type="submit" className={'button '+(deleting ? 'archive-delete-confirm' : 'primary')} disabled={busy || (!deleting && (!changed || !draft.name.trim()))}>{deleting ? '보관함 삭제' : creating ? '추가' : '변경 저장'}</button>
        </footer>
      </form>
    </div>
  </ArchiveDialog>
}
