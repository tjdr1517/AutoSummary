import { useMemo, useRef, useState } from 'react'
import type { SentCopy, SentCopyDetail, SentCopyRequest } from '../../shared/types'
import { Modal } from './components'
import { formattedBody } from './FormattedMessageBody'
import './sent-copies.css'

function status(row: SentCopy) {
  if (row.recalled) return '회수됨'
  if (!row.memoId) return '접수 미확인'
  return '읽음 ' + row.read + '/' + row.total
}

function CopyBody({ detail }: { detail: SentCopyDetail }) {
  const rich = useMemo(() => {
    try { return formattedBody(detail.rich) } catch { return null }
  }, [detail])
  return <>
    <h3>{detail.title}</h3>
    <p>{detail.sentAt} · {detail.memoId ? '서버 #' + detail.memoId : '접수 미확인'} · PC #{detail.key}
      {detail.scheduledFor && <><br/>예약 시각 {detail.scheduledFor}</>}</p>
    {!detail.memoId && <p role="status">서버 접수 여부가 확인되지 않았습니다. 중복 발송을 피하려면 다시 보내기 전에 수신자에게 확인하세요.</p>}
    <details className="copy-members" open={detail.total <= 5}>
      <summary>받는 사람 {detail.total}명 · {status(detail)}</summary>
      {detail.members.map((m, index) => <div key={index}><span>{m.name}</span><span>{m.readAt || '읽음 미확인'}</span></div>)}
    </details>
    <div className={rich ? 'message-body received-message-document' : 'copy-plain'}>{rich || detail.body}</div>
    {detail.files.length > 0 && <div className="copy-files"><b>첨부 정보 {detail.files.length}개</b>
      {detail.files.map((f, index) => <div key={index}>{f.name} · {f.size.toLocaleString('ko-KR')}바이트</div>)}
    </div>}
  </>
}

export function SentCopies({ scope }: { scope: string }) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<SentCopy[]>([])
  const [detail, setDetail] = useState<SentCopyDetail>()
  const [more, setMore] = useState(false)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const sequence = useRef(0)

  async function request(input: SentCopyRequest) {
    const n = ++sequence.current
    setBusy(true)
    setError('')
    setConfirm(false)
    try {
      const result = await window.coolcalendar.sentCopies(scope, input)
      if (sequence.current !== n) return
      if (input.action === 'list') {
        setItems(previous => input.before ? [...previous, ...result.items] : result.items)
        setMore(result.more)
      } else if (input.action === 'remove') {
        setDetail(undefined)
        setItems(previous => previous.filter(row => row.id !== input.id))
        if (items.length === 1 && more) void request({ action: 'list' })
      } else setDetail(result.detail)
    } catch {
      if (sequence.current === n) setError('발신 기록을 처리하지 못했습니다. 계정과 저장 공간을 확인한 뒤 다시 시도하세요.')
    } finally { if (sequence.current === n) setBusy(false) }
  }
  function close() {
    sequence.current++
    setOpen(false)
    setItems([])
    setDetail(undefined)
    setSearch('')
    setMore(false)
  }
  return <>
    <button className="button secondary small sent-copies-trigger" title="이 PC에 별도로 저장한 발신 기록"
      onClick={() => { setOpen(true); void request({ action: 'list' }) }}>발신 기록</button>
    {open && <Modal title="발신 기록" subtitle="이 PC에서 교무.zip으로 보낸 쪽지의 사본입니다." onClose={close}>
      <div className="sent-copies" aria-busy={busy}>
        {error && <p role="alert">{error}</p>}
        {detail ? <>
          <div className="copy-actions">
            <button className="button secondary small" disabled={busy} onClick={() => { setDetail(undefined); setConfirm(false); setError('') }}>← 기록 목록</button>
            <button className="button secondary small" disabled={busy} onClick={() => void request({action: 'open', id: detail.id})}>새로고침</button>
          </div>
          <CopyBody detail={detail}/>
          {confirm ? <div className="copy-confirm">
            <p>이 PC의 발신 기록 한 건을 영구 삭제할까요? 공식 보낸함과 상대방의 쪽지는 그대로 유지됩니다.</p>
            <button className="button secondary small" onClick={() => setConfirm(false)}>취소</button>
            <button className="button secondary small copy-remove" disabled={busy} onClick={() => void request({ action: 'remove', id: detail.id })}>기록 영구 삭제</button>
          </div> : <button className="button secondary small copy-remove" disabled={busy} onClick={() => setConfirm(true)}>이 사본 삭제</button>}
        </> : <>
          <p>기능 적용 후 보낸 쪽지부터 표시합니다. 공식 보낸함에서 지워도 사본은 여기에 남습니다. 첨부파일 원본은 별도로 저장하지 않습니다.</p>
          <form className="copy-actions" onSubmit={e => { e.preventDefault(); void request({ action: 'list', memoId: search ? Number(search) : undefined }) }}>
            <input type="search" aria-label="서버 번호" inputMode="numeric" placeholder="서버 번호로 찾기" value={search} maxLength={12}
              onChange={e => setSearch(e.target.value.replace(/\D/g, ''))}/>
            <button className="button secondary small" disabled={busy}>찾기</button>
            <button type="button" className="button secondary small" disabled={busy} onClick={() => { setSearch(''); void request({ action: 'list' }) }}>전체 보기</button>
          </form>
          {items.map(row => <button type="button" className="copy-row" key={row.id} disabled={busy} onClick={() => void request({ action: 'open', id: row.id })}>
            <strong>{row.title}</strong><b data-warning={!row.memoId}>{status(row)}</b>
            <span>{row.recipient}{row.total > 1 ? ' 외 ' + (row.total - 1) + '명' : ''} · {row.sentAt}{row.memoId ? ' · #' + row.memoId : ''}</span>
          </button>)}
          {!busy && !error && !items.length && <p className="copy-empty">표시할 발신 기록이 없습니다.</p>}
          {more && items.length > 0 && <button className="button secondary small" disabled={busy} onClick={() => void request({ action: 'list', before: items.at(-1)?.id })}>이전 기록 더 보기</button>}
        </>}
        {busy && <p role="status">발신 기록을 확인하고 있습니다…</p>}
      </div>
    </Modal>}
  </>
}
