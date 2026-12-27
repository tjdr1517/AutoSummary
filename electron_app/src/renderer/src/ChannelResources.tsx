import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SchoolChannel, SchoolSearchResult } from '../../shared/school'
import { MessageBody } from './CollaborationTools'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import { AttachmentImage, canPreviewImage } from './AttachmentImage'
import { ChannelSettings, type ChannelSettingsTab } from './ChannelSettings'
import type { ChannelAlertMode } from './school-notifications'
import { ParticipantProfile, UserAvatar } from './SchoolProfiles'

export function ChannelJump({ channels, onOpen, onClose }: { channels: SchoolChannel[]; onOpen: (id: string) => void; onClose: () => void }): React.JSX.Element {
  const [query, setQuery] = useState(''), [index, setIndex] = useState(0)
  const matches = channels.filter(c => !c.announcements && c.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)) || Number(b.unread > 0) - Number(a.unread > 0))
  const selected = Math.min(index, Math.max(0, matches.length - 1))
  function open(id: string): void { onClose(); onOpen(id) }
  useEffect(() => { document.getElementById(`channel-jump-${selected}`)?.scrollIntoView({ block: 'nearest' }) }, [selected])
  return <Modal title="대화방 바로 가기" subtitle="채널이나 개인 대화 이름을 입력하세요." onClose={onClose}><div className="channel-jump"><input data-autofocus role="combobox" aria-label="이동할 대화방" aria-expanded="true" aria-controls="channel-jump-results" aria-activedescendant={matches.length ? `channel-jump-${selected}` : undefined} value={query} onChange={e => { setQuery(e.target.value); setIndex(0) }} placeholder="예: 교무기획부, 김서연" onKeyDown={e => { if(e.nativeEvent.isComposing || e.keyCode===229) return; if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setIndex(matches.length ? (selected+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length : 0)}else if(e.key==='Enter'){e.preventDefault();if(matches[selected])open(matches[selected].id)} }} /><div role="listbox" id="channel-jump-results" aria-label="대화방 목록">{matches.map((c, i) => <button type="button" role="option" tabIndex={-1} aria-selected={i===selected} id={`channel-jump-${i}`} key={c.id} onClick={() => open(c.id)}><WorkIcon name={c.direct ? 'chat' : c.visibility==='private' ? 'lock' : 'hash'} size={18} /><span>{c.name}</span>{c.starred && <WorkIcon name="star" size={14} />}{c.unread>0 && <b>{c.unread>99?'99+':c.unread}</b>}</button>)}</div>{!matches.length && <p className="work-help">참여 중인 대화방을 찾을 수 없습니다. 새 채널은 ‘학교 채널 찾기’에서 찾아보세요.</p>}<small>↑ ↓ 선택 · Enter 이동 · Esc 닫기</small></div></Modal>
}

export function ChannelView({ children, channel, school, onStar, onInvite, onLeave, onHide, onSearch, onGlobalSearch, alertMode, onAlertMode }: {
  children: ReactNode; onGlobalSearch: () => void; alertMode: ChannelAlertMode; onAlertMode: (mode: ChannelAlertMode) => void
  channel: SchoolChannel; school: SchoolState; onStar: () => void; onInvite: () => void; onLeave: () => void; onHide: () => void; onSearch: () => void
}): React.JSX.Element {
  const [people, setPeople] = useState(false)
  const [settings, setSettings] = useState<ChannelSettingsTab | null>(null)
  const moreMenu = useRef<HTMLDivElement>(null)
  const hasSettings = Boolean(school.data?.capabilities?.channelManagement && !channel.direct && !channel.announcements)
  const members = school.data?.users.filter(u => school.data?.capabilities?.channelOrganization ? channel.memberIds.includes(u.id) : channel.visibility === 'school' ? u.active : channel.memberIds.includes(u.id)) || []
  const oneToOne = channel.direct && channel.memberIds.length === 2
  const peer = oneToOne ? members.find(member => member.id !== school.data?.user.id) : undefined
  const present = peer && school.online && school.data?.onlineUserIds?.includes(peer.id)
  const subtitle = channel.direct
    ? [peer?.department || (oneToOne ? '개인 대화' : '그룹 대화'), present && '접속 중'].filter(Boolean).join(' · ')
    : channel.description
  const scope = channel.direct ? '대화' : '채널'
  const toggleMembers = () => setPeople(open => !open)
  const membersButton = useRef<HTMLButtonElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const closeMembers = () => {
    setPeople(false)
    const trigger = membersButton.current ?? moreButton.current
    trigger?.focus()
  }
  return <><header className={`channel-header unified-channel-header compact-channel-header ${channel.announcements ? 'notice-channel-header' : ''}`}>
    <div className="channel-heading">
      {peer ? <UserAvatar user={peer}/> : <span className="channel-kind-icon" aria-hidden="true">
        <WorkIcon name={channel.announcements ? 'announcement' : channel.direct ? 'people' : channel.visibility === 'school' ? 'hash' : 'lock'} size={20}/>
      </span>}
      <div className="channel-heading-copy"><div className="channel-title-row"><h1>{hasSettings ? <button className="channel-title-button" title="채널 정보" onClick={()=>setSettings('info')}><span>{channel.name}</span><WorkIcon name="chevronDown" size={14}/></button> : channel.name}</h1>
        {!oneToOne && <button className="channel-header-button channel-members" aria-label={`${scope} 참여자 ${members.length}명`} ref={membersButton} aria-expanded={people} aria-controls="channel-members-panel" title={people ? '참여자 목록 닫기' : '참여자 목록 열기'} onClick={toggleMembers}><WorkIcon name="people" size={15}/><span>{members.length}명</span></button>}
        {school.data?.capabilities?.channelOrganization && <button className={`channel-favorite ${channel.starred ? 'is-starred' : ''}`} aria-label={channel.starred ? '즐겨찾기 해제' : '즐겨찾기 추가'} aria-pressed={Boolean(channel.starred)} title={channel.starred ? '즐겨찾기 해제' : '즐겨찾기 추가'} onClick={onStar} disabled={!school.online}><WorkIcon name="star" size={16}/></button>}
        {channel.archived && <span className="channel-archived-badge">보관됨</span>}
      </div>{subtitle && !channel.announcements && <p title={subtitle}>{subtitle}</p>}</div>
    </div>
    <div className="channel-header-actions">
      {!school.online && <span className="channel-offline" role="status">연결 확인 중</span>}
      {school.data?.capabilities?.collaboration && <button className="channel-header-button" aria-label={`이 ${scope}에서 검색`} title={`이 ${scope}에서 검색 (Ctrl+F)`} onClick={onSearch}><WorkIcon name="search" size={17}/><span>{scope} 검색</span></button>}
      <label className="channel-alert-mode" data-mode={alertMode} title={`이 ${scope}의 알림`}>
        <WorkIcon name={alertMode === 'off' ? 'bellOff' : alertMode === 'mentions' ? 'mention' : 'activity'} size={16}/>
        <select aria-label={`이 ${scope}의 알림`} value={alertMode} onChange={event => onAlertMode(event.target.value as ChannelAlertMode)}>
          <option value="all">모든 알림</option><option value="mentions">멘션만 받기</option><option value="off">알림 끄기</option>
        </select>
      </label>
      <button ref={moreButton} className="channel-header-button channel-more-trigger" popoverTarget="channel-header-menu" aria-label={`${scope} 더 보기`} title={`${scope} 더 보기`}><WorkIcon name="more" size={20}/></button>
      <div id="channel-header-menu" ref={moreMenu} popover="auto" className="channel-header-menu" aria-label={`${scope} 더 보기`}>
        {school.data?.capabilities?.collaboration && <button onClick={() => { moreMenu.current?.hidePopover(); onGlobalSearch() }}><WorkIcon name="search" size={16}/>학교 전체 검색</button>}
        {oneToOne && <button aria-expanded={people} aria-controls="channel-members-panel" onClick={() => { moreMenu.current?.hidePopover(); toggleMembers() }}><WorkIcon name="people" size={16}/>{people ? '참여자 목록 닫기' : '참여자 보기'}</button>}
        {channel.direct && school.data?.capabilities?.directHiding && <button disabled={!school.online} onClick={()=>{moreMenu.current?.hidePopover();onHide()}}><WorkIcon name="close" size={16}/>내 목록에서 숨기기</button>}
        {hasSettings && <button onClick={()=>{moreMenu.current?.hidePopover();setSettings('info')}}><WorkIcon name="info" size={16}/>채널 정보</button>}
        {hasSettings && channel.canManage && <button onClick={()=>{moreMenu.current?.hidePopover();setSettings('manage')}}><WorkIcon name="settings" size={16}/>채널 관리</button>}
        <button disabled={school.loading} onClick={()=>{moreMenu.current?.hidePopover();void school.refresh()}}><WorkIcon name="refresh" size={16}/>새로고침</button>
      </div>
    </div>
  </header>
    {settings&&hasSettings&&<ChannelSettings channel={channel} school={school} initialTab={settings} onClose={()=>setSettings(null)} onInvite={onInvite} onLeave={onLeave}/>}
    <div className="channel-body-layout">
      <div className="channel-body-content">{children}</div>
      {people && <aside id="channel-members-panel" className="channel-members-panel" aria-label={`${scope} 참여자`}>
        <header><h2>참여자 <span>{members.length}명</span></h2><button type="button" className="channel-header-button" aria-label="참여자 목록 닫기" onClick={closeMembers}><WorkIcon name="close" size={16}/></button></header>
        <ul>{members.map(member => <li key={member.id}><ParticipantProfile user={member} isSelf={member.id === school.data?.user.id}/></li>)}</ul>
        {hasSettings ? <footer><button className="button secondary" onClick={() => setSettings('members')}>채널 참여자 설정</button></footer> :
          school.data?.capabilities?.channelOrganization && !channel.direct && !channel.announcements && <footer>
            <button className="button secondary" disabled={!school.online} onClick={onInvite}>교직원 초대</button>
            {!channel.lockLeave && channel.id !== '00000000-0000-4000-8000-000000000001' && <button className="button secondary" disabled={!school.online} onClick={onLeave}>채널 나가기</button>}
          </footer>}
      </aside>}
    </div>
  </>
}

export function ChannelResources({ channel, school, kind, onOpen }: { channel: SchoolChannel; school: SchoolState; kind: 'messages' | 'files' | 'pinned'; onOpen: (rootId: string) => void }): React.JSX.Element {
  const [query, setQuery] = useState(''), [items, setItems] = useState<SchoolSearchResult[]>([]), [more, setMore] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [downloading, setDownloading] = useState('')
  const epoch = useRef(0), active = useRef(true), pending = useRef(false)
  const label = kind === 'files' ? '파일' : kind === 'pinned' ? '고정한 메시지' : '메시지'
  async function load(append: boolean, version: number): Promise<void> {
    if (append && pending.current) return
    pending.current = true; setBusy(true); setError('')
    try {
      const result = await window.coolcalendar.school.request<{ results: SchoolSearchResult[]; hasMore: boolean }>('search', { kind, channel: channel.id, q: query, offset: append ? items.length : 0 })
      if (active.current && version === epoch.current) { setItems(old => append ? [...old, ...result.results] : result.results); setMore(result.hasMore) }
    } catch (e) { if (active.current && version === epoch.current) setError(schoolError(e)) }
    finally { if (active.current && version === epoch.current) { pending.current = false; setBusy(false) } }
  }
  useEffect(() => { active.current = true; const version = ++epoch.current; setBusy(true); setItems([]); setMore(false); const timer = window.setTimeout(() => void load(false, version), 200); return () => { window.clearTimeout(timer); active.current = false; epoch.current++ } }, [kind, channel.id, query])
  async function download(item: SchoolSearchResult): Promise<void> { if (downloading) return; setDownloading(item.id); try { await window.coolcalendar.school.downloadChannel(item.id, item.body) } catch (e) { if (active.current) setError(schoolError(e)) } finally { if (active.current) setDownloading('') } }
  return <section className="channel-resources" aria-label={`${channel.direct ? '개인 대화' : '채널'} ${label}`}><div className="channel-resource-search"><WorkIcon name="search" size={18} /><input autoFocus aria-label={`이 ${channel.direct ? '대화' : '채널'} ${label} 검색`} placeholder={`${channel.name}에서 ${label} 찾기`} maxLength={100} value={query} onChange={e => setQuery(e.target.value)} /></div>{error && <div className="work-alert" role="alert">{error}<button onClick={() => void load(false, epoch.current)}>다시 시도</button></div>}<div className="channel-resource-list" aria-busy={busy}>{items.map(item => <article key={item.kind + ':' + item.id} className={kind === 'files' ? 'resource-file' : ''}>{kind === 'files' && (school.online && canPreviewImage(item.body) ? <AttachmentImage id={item.id} name={item.body}/> : <span className="channel-file-symbol"><WorkIcon name="file" size={22} /></span>)}<div><p><MessageBody body={item.body || '첨부파일 메시지'} users={school.data?.users || []} /></p><small>{school.data?.users.find(u => u.id === item.authorId)?.name} · {new Date(item.createdAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}{kind === 'files' && item.size !== undefined && ` · ${Math.max(1, Math.round(item.size / 1024))} KB`}</small><div className="work-inline-actions"><button className="resource-open" onClick={() => item.rootId && onOpen(item.rootId)}>{channel.announcements ? '공지에서 보기 →' : '대화에서 보기 →'}</button>{kind === 'files' && <button className="button secondary small" disabled={Boolean(downloading) || !school.online} onClick={() => void download(item)}><WorkIcon name="download" size={15} />{downloading === item.id ? '저장 중…' : '다운로드'}</button>}</div></div></article>)}{!busy && !error && !items.length && <div className="hub-quiet"><WorkIcon name={kind === 'files' ? 'file' : 'chat'} size={28} /><h3>{query ? '검색 결과가 없어요' : kind === 'files' ? '함께 나눌 파일을 올려 보세요' : kind === 'pinned' ? '다시 볼 메시지를 고정하세요' : '아직 대화가 없어요'}</h3><p>{query ? '다른 검색어로 찾아보세요.' : kind === 'files' ? (channel.announcements ? '공지와 질문·답변에 첨부한 파일이 여기에 모입니다.' : '대화와 답글에 공유한 파일이 여기에 모입니다.') : kind === 'pinned' ? '메시지 위의 더보기 메뉴에서 고정할 수 있어요.' : (channel.announcements ? '공지 탭에서 학교 소식을 등록해 보세요.' : '대화 탭에서 첫 메시지를 남겨 보세요.')}</p></div>}{busy && <p className="hub-quiet" role="status">불러오는 중…</p>}{more && <button className="channel-older" disabled={busy} onClick={() => void load(true, epoch.current)}>더 보기</button>}</div></section>
}

