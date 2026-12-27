import { useRef, useState } from 'react'
import type { MessageRecipient } from '../../shared/types'
import { RecipientTabs } from './ReceiptTabs'
import { WorkIcon } from './work-icons'
import './received-message-recipients.css'

function searchKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

// Some Gentoo display names repeat the account name after the job title.
export function mailDisplayName(value: string): string {
  return value.trim().replace(/^([가-힣]{2,5})(\s+.*?)?\s*\(\1\)$/, '$1$2').trimEnd()
}

function personParts(value: string) {
  const label = mailDisplayName(value)
  // School assignments are free text. Keep numbered accounts and placeholders intact.
  const match = /^([가-힣]{2,5})\s+(.+)$/.exec(label)
  if (match && !/^\d+$/.test(match[2]) && label !== '알 수 없음') {
    return { name: match[1], role: match[2] }
  }
  return { name: label }
}

export function MailPerson({ value }: { value: string }) {
  const { name, role } = personParts(value)
  return <span className="mail-person" title={value}><strong>{name}</strong>{role && <> <span className="mail-role">{role}</span></>}</span>
}

function Names({ label, people }: { label: string; people: MessageRecipient[] }): React.JSX.Element {
  return <ul aria-label={label + ' 목록'}>{people.map((person, index) =>
    <li key={person.memberKey ?? person.name + ':' + index}><MailPerson value={person.name}/></li>
  )}</ul>
}

export function RecipientRow({ label, recipients = [], controls }: { label: string; recipients?: MessageRecipient[]; controls?: React.ReactNode }) {
  return <tr>
    <th scope="row">{label}</th>
    <td><div className="mail-recipient-line">
      <div className="recipient-block">
        {recipients.length ? <RecipientList label={label} recipients={recipients}/> :
          <span className="received-recipients-empty">정보 없음</span>}
      </div>
      {controls}
    </div></td>
  </tr>
}

function RecipientList({ label, recipients, showLabel }: { label: string; recipients: MessageRecipient[]; showLabel?: boolean }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const summary = useRef<HTMLElement>(null)
  if (recipients.length <= 3) return <div className="recipient-inline">
    {showLabel && <span className="recipient-label">{label}</span>}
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
    <summary ref={summary} title={label + ' 전체 명단 보기 또는 접기'}>
      {showLabel && <span className="recipient-label">{label}</span>}
      <span className="recipient-preview">{recipients.slice(0, 2).map(person => personParts(person.name).name).join(', ')}</span>
      <span className="recipient-count">외 {recipients.length - 2}명</span>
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
    {!recipients.length && <div className="recipient-inline received-recipients-empty"><span className="recipient-label">받는 사람</span><span>정보 없음</span></div>}
    <RecipientTabs direct={recipients} copies={ccRecipients}>
      {(visible, label) => visible.length ? <RecipientList key={label} label={label} recipients={visible} showLabel={!recipients.length || !ccRecipients.length}/> : null}
    </RecipientTabs>
  </div>
}
