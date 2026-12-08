import { useEffect, useRef, useState } from 'react'
import type { DraftContext, DraftSummary } from '../../shared/message-drafts'
import type { MessengerDirectory } from '../../shared/types'
import { ComposeMessageModal, Modal } from './components'
import { WorkIcon } from './work-icons'

export function ComposePopup(): React.JSX.Element {
  const [context, setContext] = useState<DraftContext>()
  const [directory, setDirectory] = useState<MessengerDirectory>()
  const [error, setError] = useState('')
  const loading = useRef<Promise<DraftContext> | null>(null)
  useEffect(() => {
    let live = true
    document.body.classList.add('compose-popup')
    const off = window.coolcalendar.on('composer-directory', value => { if (live) setDirectory(value as MessengerDirectory) })
    loading.current ??= window.coolcalendar.drafts.load()
    void loading.current.then(value => {
      if (!live) return
      document.documentElement.dataset.theme = value.appearance.uiTheme
      document.documentElement.dataset.font = value.appearance.uiFontFamily
      window.coolcalendar.setUiZoom(value.appearance.uiFontScale / 100)
      setDirectory(value.directory); setContext(value)
    }).catch(reason => { if (live) setError(String(reason)) })
    return () => { live = false; off(); document.body.classList.remove('compose-popup') }
  }, [])
  if (!context || !directory) return <div className="draft-loading">{error || '작성창을 여는 중…'}{error && <button onClick={() => void window.coolcalendar.drafts.close()}>닫기</button>}</div>
  const close = (): void => { void window.coolcalendar.drafts.close().catch(reason => setError(String(reason))) }
  return <ComposeMessageModal workspace={context} directory={directory} mailboxId={context.mailboxId} original={context.original} initialRecipientKey={context.recipientKey ?? context.recipientKeys?.[0]} onClose={close} onSent={close}/>
}

export function DraftList({ items, onOpen, onNew, onRemove, onClose }: {
  items: DraftSummary[]; onOpen: (id: string) => void; onNew: () => void; onRemove: (id: string) => void; onClose: () => void
}): React.JSX.Element {
  const [deleting, setDeleting] = useState('')
  const [order, setOrder] = useState(() => localStorage.getItem('message-draft-sort') === 'oldest' ? 'oldest' : 'newest')
  const sorted = [...items].sort((a, b) => order === 'oldest' ? a.updated - b.updated : b.updated - a.updated)
  const compose = <button className="button primary small draft-new" onClick={onNew}><WorkIcon name="edit" size={14}/>새 쪽지</button>
  return <Modal title="임시보관함" subtitle="쪽지는 마지막 수정일로부터 한 달 후 자동 삭제됩니다." size="medium" onClose={onClose} headerActions={items.length ? compose : undefined}>
    <div className="message-draft-list">{items.length ? <>
      <div className="draft-list-caption"><span>쪽지 <b>{items.length}</b></span>
        <select aria-label="쪽지 정렬" value={order} onChange={event => {
          setOrder(event.target.value)
          localStorage.setItem('message-draft-sort', event.target.value)
        }}>
          <option value="newest">최근 수정순</option>
          <option value="oldest">오래된 수정순</option>
        </select>
      </div>
      <ul>{sorted.map(item => <li key={item.id} className="draft-row">
        <button className="draft-resume" onClick={() => onOpen(item.id)}>
          <strong>{item.title}</strong>
          {item.preview && <span className="draft-preview">{item.preview}</span>}
          <span className="draft-meta">
            {item.uncertain && <span className="draft-warning">발송 결과 확인 필요</span>}
            {item.updated > 0 && <time dateTime={new Date(item.updated).toISOString()}>{new Date(item.updated).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}</time>}
            <span className="draft-action">{item.open ? '작성창으로 이동' : '이어 쓰기'} <WorkIcon name="arrow" size={12}/></span>
          </span>
        </button>
        {!item.open && <button className="draft-delete" aria-label={item.title + ' 삭제'} title="삭제" onClick={() => setDeleting(item.id)}><WorkIcon name="trash" size={15}/><span>삭제</span></button>}
        {!item.open && deleting === item.id && <div className="draft-confirm">
          <span>이 쪽지를 삭제할까요?</span>
          <button className="button secondary small" onClick={() => setDeleting('')}>취소</button>
          <button className="button danger small" onClick={() => { onRemove(item.id); setDeleting('') }}>삭제 확인</button>
        </div>}
      </li>)}</ul>
    </> : <div className="draft-empty"><span className="draft-empty-icon"><WorkIcon name="edit" size={24}/></span>
      <strong>임시저장한 쪽지가 없습니다</strong><p>작성 중인 쪽지는 여기에 자동으로 저장됩니다.</p>{compose}
    </div>}</div>
  </Modal>
}
