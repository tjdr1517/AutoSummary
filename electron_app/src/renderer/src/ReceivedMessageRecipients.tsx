import { useRef, useState } from 'react'
import type { MessageRecipient } from '../../shared/types'
import { WorkIcon } from './work-icons'
import './received-message-recipients.css'

function searchKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

function Names({ label, people }: { label: string; people: MessageRecipient[] }): React.JSX.Element {
  return <ul aria-label={label + ' 목록'}>{people.map((person, index) =>
    <li key={person.memberKey ?? person.name + ':' + index}>{person.name}</li>
  )}</ul>
}

function RecipientList({ label, recipients }: { label: string; recipients: MessageRecipient[] }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const summary = useRef<HTMLElement>(null)
  if (recipients.length <= 3) return <div className="recipient-inline">
    <span className="recipient-label">{label}</span>
    <Names label={label} people={recipients}/>
  </div>

  const needle = searchKey(query)
  const visible = needle ? recipients.filter(person => searchKey(person.name).includes(needle)) : recipients
  return <details className="received-recipients" onToggle={event => { if (!event.currentTarget.open) setQuery('') }}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.open = false
        summary.current?.focus()
      }
    }}>
    <summary ref={summary}>
      <WorkIcon name="people" size={16}/><span className="recipient-label">{label}</span>
      <b className="recipient-count">{recipients.length}명</b>
      <span className="recipient-chevron"><WorkIcon name="chevronDown" size={16}/></span>
    </summary>
    <div className="recipient-panel">
      {recipients.length > 8 && <label className="recipient-search">
        <WorkIcon name="search" size={15}/><input type="search" value={query} aria-label={label + ' 검색'} placeholder="이름 검색" onChange={event => setQuery(event.target.value)}/>
        {needle && <span role="status">{visible.length}명</span>}
      </label>}
      {visible.length ? <Names label={label} people={visible}/> : <p className="recipient-no-match">일치하는 이름이 없습니다.</p>}
    </div>
  </details>
}

export function ReceivedMessageRecipients({ recipients = [], ccRecipients = [] }: { recipients?: MessageRecipient[]; ccRecipients?: MessageRecipient[] }): React.JSX.Element {
  return <div className="recipient-block">
    {recipients.length ? <RecipientList label="받는 사람" recipients={recipients} /> : <div className="recipient-inline received-recipients-empty"><span className="recipient-label">받는 사람</span><span>수신자 정보 없음</span></div>}
    {ccRecipients.length > 0 && <RecipientList label="참조" recipients={ccRecipients} />}
  </div>
}
