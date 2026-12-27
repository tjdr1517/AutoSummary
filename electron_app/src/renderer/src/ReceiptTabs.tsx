import { useId, useState, type ReactNode } from 'react'
import './receipt-tabs.css'

export function ReceiptTabs<T extends { cc?: boolean | number }>({ rows, isRead, children }: {
  rows: T[]
  isRead: (row: T) => boolean
  children: (visible: T[], label: string) => ReactNode
}) {
  return <RecipientTabs direct={rows.filter(row => !row.cc)} copies={rows.filter(row => row.cc)} isRead={isRead}>
    {children}
  </RecipientTabs>
}

export function RecipientTabs<T>({ direct, copies, isRead, children }: {
  direct: T[]
  copies: T[]
  isRead?: (row: T) => boolean
  children: (visible: T[], label: string) => ReactNode
}) {
  const [showCc, setShowCc] = useState(false)
  const id = useId()
  if (!copies.length) return <>{children(direct, '받는 사람')}</>
  const selected = showCc ? 1 : 0
  const groups = [{ label: '받는 사람', list: direct }, { label: '참조', list: copies }]
  if (!direct.length) return <>{children(copies, '참조')}</>
  return <div className="receipt-groups">
    <div className="receipt-tabs" role="tablist" aria-label={isRead ? '수신 구분별 읽음 확인' : '수신자 구분'}>
      {groups.map(({ label, list }, index) => {
        const read = isRead ? list.filter(isRead).length : undefined
        return <button key={label} type="button" role="tab" id={id + index} aria-controls={id}
          aria-selected={selected === index} tabIndex={selected === index ? 0 : -1}
          aria-label={read === undefined ? `${label} ${list.length}명` : `${label} ${list.length}명 중 ${read}명 읽음`}
          onClick={() => setShowCc(index === 1)}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index
            setShowCc(next === 1)
            event.currentTarget.parentElement?.querySelectorAll('button')[next].focus()
          }}>
          {label}<span>{read === undefined ? `${list.length}명` : `${read}/${list.length}`}</span>
        </button>
      })}
    </div>
    <div role="tabpanel" id={id} aria-labelledby={id + selected} tabIndex={0}>
      {children(groups[selected].list, groups[selected].label)}
    </div>
  </div>
}
