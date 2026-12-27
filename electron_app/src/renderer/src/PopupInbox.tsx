import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AppSnapshot, ArchiveFolderChange, Message, MessageArchiveFolder, MessagePageRequest } from '../../shared/types'
import { ArchiveManager, FolderMark } from './MessageArchivePicker'
import { compareMailRows } from '../../shared/message-order'
import { DirectoryPanel } from './DirectoryPanel'
import { MessageListRow } from './MessageListRow'
import { InboxLayout, InboxSearch, SideReaderActions } from './MailWindows'
import { WindowedRows } from './WindowedRows'
import { WorkIcon } from './work-icons'
import { todayIso } from './date-utils'
import { matchesMessageView, mergeMessages, messageIdentity, messageReaderKey } from './mail-page'
import { useInboxNavigation } from './use-inbox-navigation'
import { searchTermPattern } from './mail-search-highlight'
import { useScrollPages, useSearchTerm } from './use-scroll-pages'

type Cursor = Pick<MessagePageRequest, 'beforeKey' | 'beforeWhen'>
const tabs = { inbox: '받은 쪽지', unread: '안 읽음', sent: '보낸 쪽지' }
type Tab = keyof typeof tabs

// Filing order spans received and sent messages with independent keys.
function appendFiled(current: Message[], incoming: Message[]) {
  const ids = new Set(current.map(messageIdentity))
  return current.concat(incoming.filter(row => !ids.has(messageIdentity(row))))
}

function useInboxFilters() {
  const [query, setQuery] = useState('')
  const [filesOnly, setFilesOnly] = useState(false)
  return { query, setQuery, filesOnly, setFilesOnly, term: useSearchTerm(query, 100) }
}

export function PopupInbox({ windowId, snapshot, lastRead, archive, onOpen, onRead, renderReader, notification, onFull, onCompose, onLogin, peer }: {
  windowId: string; snapshot: AppSnapshot; lastRead?: { key: number; scope: string }; onOpen: (message: Message, term: string, replace?: string) => void
  onRead: (message: Message) => void; notification?: Message
  renderReader: (message: Message, term: string, close: () => void) => ReactNode
  archive: { scope: string; folders?: MessageArchiveFolder[]; error: string; reload: () => void; manage?: (change: ArchiveFolderChange) => Promise<MessageArchiveFolder[]>; open: () => void }
  onFull: (filter: Tab, query: string, type: 'attachment' | 'all', folderId?: string) => void
  onCompose: (keys?: number[]) => void; onLogin: () => void; peer: (message: Message) => string
}) {
  const [filter, setFilter] = useState<Tab>('inbox')
  const [inArchive, setInArchive] = useState(false)
  const [folderId, setFolderId] = useState('')
  const [managerTrigger, setManagerTrigger] = useState<HTMLButtonElement | null>(null)
  const folder = inArchive ? archive.folders?.find(item => item.id === folderId) ?? archive.folders?.[0] : undefined
  const activeFolderId = folder?.id
  const mailFilters = useInboxFilters()
  const archiveFilters = useInboxFilters()
  const { query, setQuery, filesOnly, setFilesOnly, term } = inArchive ? archiveFilters : mailFilters
  const [detail, setDetail] = useState<Message | null>(null)
  const pattern = useMemo(() => term ? searchTermPattern(term) : undefined, [term])
  const { directory, config, mailChange } = snapshot
  const docked = config.mailWindowMode === 'popup' && config.popupReaderMode === 'right'
  const available = inArchive ? !!folder : !!config.dbPath && (!directory.mailboxLocked || !!directory.accountActive)
  const messageFilter = filesOnly ? 'attachment' : 'all'
  const request = useCallback(async (cursor?: Cursor) => {
    const page = await window.coolcalendar.getMessagePage({
      readFilter: activeFolderId ? 'inbox' : filter, messageFilter, query: term, limit: 100, preview: !!cursor && !term && !activeFolderId,
      archive: activeFolderId ? { scope: archive.scope, id: activeFolderId } : undefined, ...cursor
    })
    return { rows: page.messages, next: page.hasMore && page.nextBeforeKey
      ? { beforeKey: page.nextBeforeKey, beforeWhen: page.nextBeforeWhen } : undefined }
  }, [filter, messageFilter, term, archive.scope, activeFolderId])
  const feed = useScrollPages<Message, Cursor>(request, available, inArchive ? appendFiled : mergeMessages, () =>
    snapshot.messages.filter(row => row.direction === 'recv').sort(compareMailRows).slice(0, 100))
  const { rows, setRows, reset } = feed
  // Renaming, recoloring or reordering a folder must not reset the list's
  // scroll position. Only refresh the same folder if its filings changed.
  const previousFolder = useRef(folder)
  useEffect(() => {
    const previous = previousFolder.current
    previousFolder.current = folder
    if (!folder || previous?.id !== folder.id || previous.items === folder.items) return
    if (previous.items.length !== folder.items.length || folder.items.some((item, i) => {
      const old = previous.items[i]
      return item.key !== old.key || item.direction !== old.direction || item.sequence !== old.sequence || item.ref !== old.ref
    })) reset()
  }, [folder, reset])
  const [openError, setOpenError] = useState('')
  const selection = useRef(0)
  const [arrivals, setArrivals] = useState<Message[]>([])
  useEffect(() => { setOpenError(''); setArrivals([]) }, [request])
  const showNewest = () => {
    if (feed.list.current) feed.list.current.scrollTop = 0
    if (arrivals.length) {
      setRows(current => mergeMessages(current, arrivals))
      setArrivals([])
    }
  }
  const refresh = () => {
    setOpenError(''); setArrivals([])
    if (inArchive) archive.reload()
    reset()
  }
  const applied = useRef(mailChange?.revision ?? 0)
  useEffect(() => {
    if (!mailChange || mailChange.revision <= applied.current || feed.loading) return
    const gap = mailChange.reset || mailChange.revision !== applied.current + 1
    applied.current = mailChange.revision
    if (inArchive) {
      const updated = new Map(snapshot.messages.map(message => [messageIdentity(message), message.unread]))
      setRows(current => current.map(row => {
        const unread = updated.get(messageIdentity(row))
        return unread === undefined || unread === row.unread ? row : { ...row, unread }
      }))
      return
    }
    if (gap) { setArrivals([]); reset(); return }
    const changed = new Set(mailChange.changed)
    const invalid = new Set([...mailChange.removed, ...changed])
    const fresh = snapshot.messages.filter(row => changed.has(messageIdentity(row)) &&
      matchesMessageView(row, filter, messageFilter, term, snapshot.analyses))
    // Keep the current row anchored while the user is reading older mail.
    // Read flags and removals still apply immediately to existing rows.
    const defer = (feed.list.current?.scrollTop ?? 0) > 80 && rows.length > 0
    const pending = defer ? fresh.filter(row => compareMailRows(row, rows[0]) < 0) : []
    const visible = pending.length ? fresh.filter(row => !pending.includes(row)) : fresh
    setArrivals(current => mergeMessages(current.filter(row => !invalid.has(messageIdentity(row))),pending))
    setRows(current => {
      const kept = current.filter(row => !invalid.has(messageIdentity(row)))
      return visible.length ? mergeMessages(kept, visible) : kept.length === current.length ? current : kept
    })
  }, [mailChange, snapshot.messages, snapshot.analyses, feed.loading, feed.list, rows, reset, setRows, filter, messageFilter, term, inArchive])
  useEffect(() => {
    if (!lastRead || lastRead.scope !== config.messageStateDbId || (!inArchive && filter === 'sent')) return
    setRows(current => !inArchive && filter === 'unread' ? current.filter(row => row.key !== lastRead.key)
      : current.map(row => row.direction === 'recv' && row.key === lastRead.key && row.unread ? { ...row, unread: false } : row))
  }, [lastRead, config.messageStateDbId, filter, setRows, inArchive])
  const read = useCallback((message: Message, replace?: string) => {
    const sequence = ++selection.current
    setOpenError('')
    const display = (full: Message) => {
      if (sequence !== selection.current) return
      if (docked) { setDetail(full); onRead(full) }
      if (!docked || replace) onOpen(full, term, replace)
    }
    if (!message.preview) { display(message); return }
    if (docked) setDetail(null)
    void window.coolcalendar.resolveMessagePreview(config.messageStateDbId,message.key,message.direction,message.memoId)
      .then(display)
      .catch(error => { if (sequence === selection.current) setOpenError(String(error)) })
  }, [docked, onOpen, onRead, term, config.messageStateDbId])
  const { selected, selectedIndex, select, clear } = useInboxNavigation(feed, messageReaderKey, docked, read,
    !inArchive && filter === 'unread' ? message => {
      const next = rows.findIndex(row => compareMailRows(row, message) > 0)
      return next < 0 ? rows.length : next
    } : undefined)
  const close = useCallback(() => {
    ++selection.current
    clear()
    setDetail(null)
  }, [clear])
  const opened = useRef<Message | null>(null)
  useLayoutEffect(() => () => { opened.current = null }, [])
  useLayoutEffect(() => {
    close()
    return () => { ++selection.current }
  }, [request, docked, available, close])
  useEffect(() => {
    if (!notification || notification === opened.current || !docked) return
    if (inArchive || filter !== 'inbox' || filesOnly || term || query) {
      setInArchive(false); setFilter('inbox'); mailFilters.setFilesOnly(false); mailFilters.setQuery('')
      return
    }
    opened.current = notification
    select(notification)
    showNewest()
  }, [notification, inArchive, filter, filesOnly, term, query, docked, select])
  const today = todayIso()
  const unread = snapshot.messageCounts?.unread
  const canWrite = directory.accountActive
  const login = <button className="button primary small" onClick={onLogin}><WorkIcon name="mail" size={15}/>로그인</button>
  const contacts = useMemo(() => <DirectoryPanel popup directory={directory} onMessage={onCompose}/>, [directory, onCompose])
  const directoryPanel = canWrite ? contacts :
    <div className="popup-empty"><p>쿨메신저에 로그인하면 조직도를 볼 수 있습니다.</p>{login}</div>
  return <InboxLayout windowId={windowId} startExpanded={!!canWrite} directory={directoryPanel}
    reader={docked && selected && (detail ? renderReader(detail, term, close) : <>
      <header className="message-detail-header"><SideReaderActions onClose={close}/></header>
      <p className="popup-empty" role={openError ? 'alert' : 'status'}>{openError || '쪽지를 불러오는 중…'}</p>
    </>)} onCloseReader={close}
    onFull={() => inArchive && !folder ? archive.open() : onFull(inArchive ? 'inbox' : filter, query.trim(), messageFilter, folder?.id)}
    search={<InboxSearch value={query} onChange={setQuery} pending={query.trim() !== term || feed.loading}/>}
    compose={canWrite ? <button className="button primary small" title="받는 사람 없이 새 쪽지 작성" onClick={() => onCompose()}><WorkIcon name="edit" size={16}/>새 쪽지</button> : login}>
    <section className="popup-inbox" aria-label="쪽지 목록">
      <nav aria-label="쪽지 분류">{(Object.keys(tabs) as Tab[]).map(key => <button key={key} aria-pressed={!inArchive && filter === key}
        onClick={() => { setInArchive(false); setFilter(key) }}>{tabs[key]}{key === 'unread' && !!unread && <b title={`안 읽은 쪽지 ${unread}개`}>{unread}</b>}</button>)}
        <button type="button" className="popup-archive" title="쪽지 보관함 열기" aria-pressed={inArchive}
          onClick={() => archive.scope ? setInArchive(true) : archive.open()}><WorkIcon name="archive" size={15}/>보관함</button>
        <div className="popup-tools">
          <button className="popup-files" title="첨부파일이 있는 쪽지만 보기" aria-label="첨부파일이 있는 쪽지만 보기"
            aria-pressed={filesOnly} onClick={() => setFilesOnly(!filesOnly)}><WorkIcon name="paperclip" size={16}/></button>
          <button title="새로고침" aria-label="쪽지 새로고침" disabled={feed.loading} onClick={refresh}><WorkIcon name="refresh" size={16}/></button>
        </div>
      </nav>
      {folder && <div className="popup-folder">
        <FolderMark folder={folder}/>
        <select aria-label="쪽지 보관함 선택" value={folder.id} onChange={event => setFolderId(event.target.value)}>
          {archive.folders?.map(item => <option key={item.id} value={item.id}>{item.name} ({item.items.length})</option>)}
        </select>
        {archive.manage && <button type="button" className="icon-button popup-manage" title="보관함 관리" aria-label="보관함 관리"
          aria-haspopup="dialog" onClick={event=>{setFolderId(folder.id); setManagerTrigger(event.currentTarget)}}>
          <WorkIcon name="settings" size={16}/><span>관리</span>
        </button>}
        {managerTrigger && archive.manage && archive.folders && <ArchiveManager trigger={managerTrigger}
          initialId={folder.id} folders={archive.folders} onClose={()=>setManagerTrigger(null)} onUpdate={archive.manage}/>}
      </div>}
      {inArchive && archive.error && <div role="alert" className="directory-alert">{archive.error}
        <button className="button secondary small" onClick={refresh}>다시 시도</button></div>}
      {!docked && openError && <div role="alert" className="directory-alert">{openError}</div>}
      {inArchive && !folder ? <div className="popup-empty" role="status">{!archive.error && (archive.folders ? '보관함이 없습니다.' : '보관함을 불러오는 중…')}</div> :
        !available ? <div className="popup-empty">쿨메신저에 로그인하면 쪽지를 확인할 수 있습니다.</div> :
        <div ref={feed.list} className="message-list" aria-busy={feed.loading}
          onScroll={event=>{ if (arrivals.length && event.currentTarget.scrollTop < 24) showNewest() }}>
          {arrivals.length > 0 && <div className="new-message-notice-wrap"><button className="new-message-notice" onClick={showNewest}>
            새 쪽지 {arrivals.length}개 <span aria-hidden="true">↑</span>
          </button></div>}
          <WindowedRows kind="mail" items={rows} itemKey={messageIdentity} pinnedIndex={selectedIndex} estimate={config.messageDensity === 'compact' ? 76 : 104}>
            {(message,index,measure) => <MessageListRow index={index} measure={measure} pattern={pattern}
              message={message} peer={peer(message)} today={today} selected={index === selectedIndex} onSelect={select}
              analysis={message.direction === 'recv' ? snapshot.analyses[message.key] : undefined} linked={false}/>}
          </WindowedRows>
          {!rows.length && !feed.error && !feed.loading && <div className="popup-empty">
            {term || filesOnly ? '조건에 맞는 쪽지가 없습니다.' : inArchive ? '이 보관함에 저장한 쪽지가 없습니다.' : filter === 'unread' ? '안 읽은 쪽지가 없습니다.' : '표시할 쪽지가 없습니다.'}
            {(term || filesOnly) && <button className="button secondary small" onClick={()=>{setQuery('');setFilesOnly(false)}}>검색 조건 지우기</button>}
          </div>}
          {feed.error && <div className="popup-empty" role="alert">{feed.error}<button className="button secondary small" onClick={feed.retry}>다시 시도</button></div>}
          <div ref={feed.end} className="mail-load-end" role="status">{feed.loading && '불러오는 중…'}</div>
        </div>}
    </section>
  </InboxLayout>
}
