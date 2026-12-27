import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { WORK_LINK_DESCRIPTION_LIMIT, type WorkLink, type WorkLinkInput, type WorkLinksCollection, type WorkLinkChange } from '../../shared/types'
import { isWorkLinkOption, normalizeWorkLinkUrl, workLinkColors, workLinkIcons, workLinkLayouts, type WorkLinkColor, type WorkLinkIcon } from '../../shared/work-links'
import { Modal } from './components'
import { confirmAction } from './confirmation'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import './work-links.css'

const searchText = (value: string): string => value.normalize('NFC').toLocaleLowerCase('ko-KR')
const workLinkDragType = 'application/x-coolcalendar-work-link'

function matchesLink(link: WorkLink, terms: string[]): boolean {
  const text = searchText([link.title, link.url, link.description, link.ownerName].join(' '))
  return terms.every(term => text.includes(term))
}

export function WorkLinks({ scope, userId, admin, writable, revision, onSuccess }: {
  scope:string; userId:string; admin:boolean; writable:boolean; revision?:number; onSuccess: (message: string) => void
}): React.JSX.Element {
  const [collection, setCollection] = useState<WorkLinksCollection | null>(null)
  const [arrangement, setArrangement] = useState<(WorkLinksCollection & { moves:{id:string;before:string|null}[] }) | null>(null)
  const [savingArrangement, setSavingArrangement] = useState(false)
  const [drag, setDrag] = useState<{ id: string; target?: string } | null>(null)
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<{ link?: WorkLink; draft?: WorkLinkInput } | null>(null)
  const [legacy, setLegacy] = useState<WorkLinkInput[]>([])
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [reload, setReload] = useState(0)
  const [removing, setRemoving] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const arrangeButton = useRef<HTMLButtonElement>(null)
  const layoutSelect = useRef<HTMLSelectElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const links = collection?.links
  const canManage = (link:WorkLink) => writable && (admin || link.ownerId === userId)
  const localCandidates = legacy.filter(old => !links?.some(link => link.url === old.url && link.title === old.title))
  const terms = searchText(query.trim()).split(/\s+/).filter(Boolean)
  const shown = arrangement?.links ?? links?.filter(link => !terms.length || matchesLink(link, terms)) ?? []
  const layout = arrangement?.layout ?? collection?.layout ?? 'cards'

  useEffect(() => {
    let active = true
    void window.coolcalendar.workLinks.getCollection(scope).then(
      items => { if (active) { applyCollection(items); setLoadError('') } },
      error => { if (active) setLoadError(schoolError(error)) }
    )
    return () => { active = false }
  }, [scope, revision, writable, reload])

  useEffect(() => {
    let active = true
    void window.coolcalendar.workLinks.localLinks().then(items => { if (active) setLegacy(items) })
      .catch(error => { if (active) setActionError(schoolError(error)) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    function focusSearch(event: KeyboardEvent): void {
      if (!searchInput.current || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
      if (document.querySelector('[role="dialog"], .work-link-menu:popover-open')) return
      event.preventDefault()
      searchInput.current.focus()
      searchInput.current.select()
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])

  function applyCollection(items: WorkLinksCollection): void {
    setCollection(current => current && current.revision > items.revision ? current : items)
  }

  function beginArrangement(): void {
    if (!collection) return
    setActionError('')
    setArrangement({ ...collection, moves:[] })
    requestAnimationFrame(() => (layoutSelect.current ?? document.querySelector<HTMLButtonElement>('.work-link-grip'))?.focus())
  }

  function endArrangement(): void {
    setArrangement(null)
    setDrag(null)
    requestAnimationFrame(() => arrangeButton.current?.focus())
  }

  async function saveArrangement(): Promise<void> {
    if (!arrangement || savingArrangement) return
    setSavingArrangement(true)
    setActionError('')
    try {
      applyCollection(await window.coolcalendar.workLinks.change(scope, {action:'arrange', layout:arrangement.layout, revision:arrangement.revision, moves:arrangement.moves}))
      endArrangement()
      onSuccess('링크 배치를 저장했습니다.')
    } catch (error) {
      setActionError(schoolError(error))
    } finally {
      setSavingArrangement(false)
    }
  }

  function moveLink(from: number, to: number): void {
    if (!arrangement || savingArrangement || from === to || from < 0 || from >= arrangement.links.length || to < 0 || to >= arrangement.links.length) return
    const next = [...arrangement.links]
    const [link] = next.splice(from, 1)
    if (!canManage(link)) return
    next.splice(to, 0, link)
    setArrangement({ ...arrangement, links: next, moves:[...arrangement.moves,{id:link.id,before:next[to+1]?.id ?? null}] })
    requestAnimationFrame(() => document.getElementById(`work-link-grip-${link.id}`)?.focus())
  }

  function dragOver(event: DragEvent<HTMLUListElement>): void {
    if (!drag || !event.dataTransfer.types.includes(workLinkDragType)) return
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.work-link-card')?.dataset.linkId : undefined
    if (!target || target === drag.id) {
      if (drag.target) setDrag({ id: drag.id })
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (drag.target !== target) setDrag({ id: drag.id, target })
  }

  function dropLink(event: DragEvent<HTMLUListElement>): void {
    if (!drag || !event.dataTransfer.types.includes(workLinkDragType)) return
    event.preventDefault()
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.work-link-card')?.dataset.linkId : undefined
    moveLink(shown.findIndex(link => link.id === drag.id), shown.findIndex(link => link.id === target))
    setDrag(null)
  }

  function clearSearch(): void {
    setQuery('')
    searchInput.current?.focus()
  }

  async function openLink(link: WorkLink): Promise<void> {
    setActionError('')
    try {
      await window.coolcalendar.openExternal(link.url)
    } catch {
      setActionError('기본 브라우저에서 링크를 열지 못했습니다.')
    }
  }

  async function removeLink(link: WorkLink): Promise<void> {
    const confirmed = await confirmAction({ title: '학교 링크 모음에서 삭제할까요?', subject: link.title, confirmLabel: '삭제', destructive: true })
    if (!confirmed) return
    setActionError('')
    setRemoving(true)
    try {
      const remaining = await window.coolcalendar.workLinks.change(scope,{action:'remove',id:link.id,version:link.version})
      applyCollection(remaining)
      if (!remaining.links.length) setQuery('')
      const index = shown.findIndex(item => item.id === link.id)
      const next = shown[index + 1] ?? shown[index - 1]
      requestAnimationFrame(() => {
        const nextButton = next && document.getElementById(`work-link-open-${next.id}`)
        const destination = nextButton || searchInput.current || addButton.current
        destination?.focus()
      })
      onSuccess('링크를 삭제했습니다.')
    } catch (error) {
      setActionError(schoolError(error))
    } finally {
      setRemoving(false)
    }
  }

  return <section className="hub-page work-links" aria-labelledby="work-links-title">
    <div className="work-links-content">
      <header className="work-links-header">
        <h1 id="work-links-title">학교 링크 모음</h1>
        {arrangement ? <div className="work-links-tools work-links-arrange-tools">
          {admin && <label className="work-links-layout-picker"><span>학교 전체 보기</span>
            <select ref={layoutSelect} value={layout} disabled={savingArrangement} onChange={event => {
              const value = event.target.value
              if (isWorkLinkOption(workLinkLayouts, value)) setArrangement({ ...arrangement, layout: value })
            }}>
              {Object.entries(workLinkLayouts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
          <button type="button" className="button secondary" disabled={savingArrangement} onClick={() => {
            if (actionError) setReload(current => current + 1)
            setActionError('')
            endArrangement()
          }}>취소</button>
          <button type="button" className="button primary" disabled={!writable || savingArrangement || (!arrangement.moves.length && layout === collection?.layout)} onClick={() => void saveArrangement()}>{savingArrangement ? '저장 중…' : '배치 저장'}</button>
        </div> : <div className="work-links-tools">
          {!!links?.length && <div className="work-link-search" role="search" aria-label="링크 모음 검색">
            <WorkIcon name="search" size={16} />
            <input ref={searchInput} type="search" aria-label="저장된 링크 검색" placeholder="링크 검색" aria-keyshortcuts="Control+F" value={query}
              onChange={event => setQuery(event.target.value)} onKeyDown={event => {
                if (query && event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); clearSearch() }
              }} />
            {query
              ? <button type="button" className="work-link-icon-button" aria-label="검색어 지우기" onClick={clearSearch}><WorkIcon name="close" size={14} /></button>
              : <kbd aria-hidden="true">Ctrl+F</kbd>}
          </div>}
          {(admin || (links && links.length > 1 && links.some(canManage))) && <button ref={arrangeButton} type="button" className="button secondary work-link-arrange" disabled={!writable || !collection || removing} onClick={beginArrangement}>
            <WorkIcon name="board" size={16} />배치 편집
          </button>}
          <button ref={addButton} type="button" className="button primary work-link-add" disabled={!writable || !links || removing} onClick={() => { setActionError(''); setEditor({}) }}>
            <WorkIcon name="plus" size={16} />링크 추가
          </button>
        </div>}
      </header>
      {arrangement && shown.length > 1 && <p className="work-links-arrange-hint">{admin ? '링크' : '내가 등록한 링크'}의 손잡이를 드래그하거나 화살표로 순서를 바꾸세요.</p>}
      {loadError && <div className="work-alert" role="alert">{loadError}
        <button type="button" className="button secondary small" onClick={() => { setLoadError(''); setReload(current => current + 1) }}>다시 불러오기</button>
      </div>}
      {actionError && <div className="work-alert" role="alert">{actionError}</div>}
      {!links && !loadError && <p role="status">링크를 불러오는 중…</p>}
      {links?.length === 0 && <div className="work-links-empty">
        <span className="work-link-marker"><WorkIcon name="link" size={19} /></span>
        <div><h2>아직 공유된 링크가 없습니다</h2><p>교직원과 함께 쓸 업무 사이트를 등록해 보세요.</p></div>
      </div>}
      {!!links?.length && <p className={shown.length ? 'sr-only' : 'work-links-no-results'} role="status">
        {shown.length ? `링크 ${shown.length}개` : '검색어와 일치하는 링크가 없습니다.'}
      </p>}
      {!!shown.length && <ul className="work-link-list" data-layout={layout} data-arranging={arrangement ? '' : undefined} aria-label="저장된 링크"
        onDragOver={arrangement ? dragOver : undefined} onDrop={arrangement ? dropLink : undefined} onDragLeave={event => {
          if (drag?.target && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDrag({ id: drag.id })
        }}>
        {shown.map((link, index) => <WorkLinkCard key={link.id} link={link} removing={removing} manageable={canManage(link)}
          onOpen={() => void openLink(link)} onEdit={() => { setActionError(''); setEditor({ link }) }} onRemove={() => void removeLink(link)}
          arrangement={arrangement ? {
            index, count: shown.length, busy: savingArrangement, dragging: drag?.id === link.id, target: drag?.target === link.id,
            move: step => moveLink(index, index + step), start: () => setDrag({ id: link.id }), end: () => setDrag(null)
          } : undefined} />)}
      </ul>}
      {!arrangement && collection && localCandidates.length > 0 && <details className="work-link-legacy">
        <summary>이 PC의 기존 링크 {localCandidates.length}개</summary>
        <ul>{localCandidates.map(link => <li key={link.id}><span><b>{link.title}</b><small>{link.url}</small></span>
          <button type="button" className="button secondary small" disabled={!writable} onClick={() => setEditor({draft:link})}>학교에 등록</button></li>)}</ul>
      </details>}
    </div>
    {editor && <WorkLinkEditor initial={editor.link ?? editor.draft} editing={editor.link} writable={writable} onClose={() => setEditor(null)} onSave={async input => {
      const saved = await window.coolcalendar.workLinks.change(scope,input)
      applyCollection(saved)
      if (input.action === 'create') setQuery('')
      const updated = input.action === 'edit' && saved.links.find(link => link.id === input.id)
      if (updated && terms.length && !matchesLink(updated, terms)) requestAnimationFrame(() => searchInput.current?.focus())
      setEditor(null)
      onSuccess(input.action === 'edit' ? '링크를 수정했습니다.' : '학교 링크 모음에 등록했습니다.')
    }} />}
  </section>
}

interface WorkLinkOrderControls {
  index: number; count: number; busy: boolean; dragging: boolean; target: boolean
  move: (step: number) => void; start: () => void; end: () => void
}

function WorkLinkCard({ link, removing, manageable, onOpen, onEdit, onRemove, arrangement }: {
  link: WorkLink; removing: boolean; manageable: boolean; onOpen: () => void; onEdit: () => void; onRemove: () => void
  arrangement?: WorkLinkOrderControls
}): React.JSX.Element {
  const menuId = useId()
  const descriptionId = useId()
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const host = new URL(link.url).host

  function choose(action: () => void): void {
    menu.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
    action()
  }

  const content = <>
      <span className="work-link-marker"><WorkIcon name={link.icon ?? 'link'} size={17} /></span>
      <span className="work-link-label">
        <b title={link.title}>{link.title}</b>
        <small title={host + ' · 등록자 ' + link.ownerName}><span>{host}</span><WorkIcon name="externalLink" size={12}/><span>· {link.ownerName}</span></small>
      </span>
      {link.description && <span className="work-link-description" id={descriptionId} title={link.description}>{link.description}</span>}
  </>

  return <li className="work-link-card" data-link-id={link.id} data-link-color={link.color ?? 'purple'}
    data-dragging={arrangement?.dragging || undefined} data-drop-target={arrangement?.target || undefined}>
    {arrangement ? <>
      <div className="work-link-open">{content}</div>
      {manageable && arrangement.count > 1 && <div className="work-link-order-controls" aria-label={`${link.title} 순서`}>
        <button type="button" className="work-link-icon-button work-link-grip" id={`work-link-grip-${link.id}`} draggable={!arrangement.busy} disabled={arrangement.busy}
          aria-label={`${link.title} 순서 변경, ${arrangement.count}개 중 ${arrangement.index + 1}번째`} aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
          title="드래그 또는 방향키로 이동" onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData(workLinkDragType, link.id)
            const card = event.currentTarget.closest('li')
            if (card) {
              const rect = card.getBoundingClientRect()
              event.dataTransfer.setDragImage(card, event.clientX - rect.left, event.clientY - rect.top)
            }
            arrangement.start()
          }} onDragEnd={arrangement.end} onKeyDown={event => {
            if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
            event.preventDefault()
            arrangement.move(event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1)
          }}><WorkIcon name="grip" size={16} /></button>
        <button type="button" className="work-link-icon-button work-link-order-before" disabled={arrangement.busy || arrangement.index === 0}
          aria-label={`${link.title} 앞으로 이동`} title="앞으로 이동" onClick={() => arrangement.move(-1)}><WorkIcon name="chevronDown" size={14} /></button>
        <button type="button" className="work-link-icon-button" disabled={arrangement.busy || arrangement.index === arrangement.count - 1}
          aria-label={`${link.title} 뒤로 이동`} title="뒤로 이동" onClick={() => arrangement.move(1)}><WorkIcon name="chevronDown" size={14} /></button>
      </div>}
    </> : <>
      <button type="button" className="work-link-open" id={`work-link-open-${link.id}`} title={link.url} aria-label={`${link.title} 기본 브라우저에서 열기`}
        aria-describedby={link.description ? descriptionId : undefined} onClick={onOpen}>{content}</button>
      {manageable && <><button ref={trigger} type="button" className="work-link-icon-button work-link-options" popoverTarget={menuId} aria-label={`${link.title} 더 보기`} title="더 보기" disabled={removing}>
        <WorkIcon name="more" size={18} />
      </button>
      <div ref={menu} id={menuId} popover="auto" className="work-link-menu" role="group" aria-label={`${link.title} 관리`}>
        <button type="button" onClick={() => choose(onEdit)}><WorkIcon name="edit" size={15} />링크 수정</button>
        <button type="button" className="work-link-delete" onClick={() => choose(onRemove)}><WorkIcon name="trash" size={15} />링크 삭제</button>
      </div></>}
    </>}
  </li>
}

function WorkLinkEditor({ initial, editing, writable, onClose, onSave }: {
  initial?: WorkLinkInput; editing?:WorkLink; writable:boolean; onClose: () => void
  onSave: (input: Extract<WorkLinkChange,{action:'create'|'edit'}>) => Promise<void>
}): React.JSX.Element {
  const [requestId] = useState(() => crypto.randomUUID())
  const [title, setTitle] = useState(initial?.title ?? '')
  const [url, setUrl] = useState(initial?.url ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [icon, setIcon] = useState<WorkLinkIcon>(initial?.icon ?? 'link')
  const [color, setColor] = useState<WorkLinkColor>(initial?.color ?? 'purple')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ field?: 'title' | 'url'; message: string } | null>(null)
  const urlInput = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const close = (): void => { if (!saving) onClose() }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (saving || !writable) return
    const address = normalizeWorkLinkUrl(url)
    if (!address) {
      setError({ field: 'url', message: url.trim() ? 'http:// 또는 https://로 시작하는 웹 주소를 입력해 주세요.' : '웹 주소를 입력해 주세요.' })
      urlInput.current?.focus()
      return
    }
    if (!title.trim()) {
      setError({ field: 'title', message: '링크 이름을 입력해 주세요.' })
      titleInput.current?.focus()
      return
    }
    setSaving(true)
    setError(null)
    try {
      const fields = {title,url:address,description,icon,color}
      await onSave(editing ? {...fields,action:'edit',id:editing.id,version:editing.version} : {...fields,action:'create',requestId})
    } catch (reason) {
      setError({ message: schoolError(reason) })
    } finally {
      setSaving(false)
    }
  }

  return <Modal title={editing ? '링크 수정' : '학교 링크 등록'} subtitle="이 학교의 모든 교직원이 볼 수 있습니다." onClose={close}>
    <form className="work-form work-link-form modal-form" noValidate onSubmit={event => void submit(event)} aria-describedby={error && !error.field ? errorId : undefined}>
      <div className="modal-form-body work-form">
        <label>웹 주소
          <input ref={urlInput} type="url" dir="ltr" value={url} onChange={event => { setUrl(event.target.value); setError(null) }} placeholder="https://example.com" required maxLength={4096} spellCheck={false} readOnly={saving}
            data-autofocus={initial ? undefined : ''} aria-invalid={error?.field === 'url'} aria-describedby={error?.field === 'url' ? errorId : undefined} />
          {error?.field === 'url' && <span className="work-form-error" id={errorId} role="alert">{error.message}</span>}
        </label>
        <label>링크 이름
          <input ref={titleInput} value={title} onChange={event => { setTitle(event.target.value); setError(null) }} placeholder="예: 업무 포털" required maxLength={120} readOnly={saving}
            data-autofocus={initial ? '' : undefined} aria-invalid={error?.field === 'title'} aria-describedby={error?.field === 'title' ? errorId : undefined} />
          {error?.field === 'title' && <span className="work-form-error" id={errorId} role="alert">{error.message}</span>}
        </label>
        <label><span>설명 <small>선택</small></span>
          <textarea rows={3} value={description} onChange={event => { setDescription(event.target.value); setError(null) }} placeholder="예: 공문 확인 및 결재" maxLength={WORK_LINK_DESCRIPTION_LIMIT} readOnly={saving} />
        </label>
        <div className="work-link-appearance">
          <fieldset disabled={saving} data-link-color={color}>
            <legend>아이콘</legend>
            <div className="work-link-choices">
              {(Object.keys(workLinkIcons) as WorkLinkIcon[]).map(value => <label className="work-link-choice" key={value} title={workLinkIcons[value]}>
                <input className="sr-only" type="radio" name={`${errorId}-icon`} aria-label={workLinkIcons[value]} checked={icon === value} onChange={() => setIcon(value)} />
                <span><WorkIcon name={value} size={17} /></span>
              </label>)}
            </div>
          </fieldset>
          <fieldset disabled={saving}>
            <legend>색상</legend>
            <div className="work-link-choices">
              {(Object.keys(workLinkColors) as WorkLinkColor[]).map(value => <label className="work-link-choice work-link-color-choice" key={value} title={workLinkColors[value]} data-link-color={value}>
                <input className="sr-only" type="radio" name={`${errorId}-color`} aria-label={workLinkColors[value]} checked={color === value} onChange={() => setColor(value)} />
                <span><i>{color === value && <WorkIcon name="check" size={12} />}</i></span>
              </label>)}
            </div>
          </fieldset>
        </div>
      </div>
      {error && !error.field && <p className="work-form-error" id={errorId} role="alert">{error.message}</p>}
      <footer className="work-form-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={close}>취소</button>
        <button type="submit" className="button primary" disabled={!writable || saving}>{saving ? '저장 중…' : editing ? '변경 저장' : '학교에 등록'}</button>
      </footer>
    </form>
  </Modal>
}
