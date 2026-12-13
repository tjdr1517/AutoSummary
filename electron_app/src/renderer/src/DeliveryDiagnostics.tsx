import { useState } from 'react'
import type { DeliveryReport, DeliveryStage, MessengerDirectory } from '../../shared/types'
import { Modal } from './components'
import './delivery-diagnostics.css'

const labels: Record<DeliveryStage, string> = {
  copyError: '발신 기록 별도 저장 지연',
  received: '쪽지 수신', local: '교무.zip 저장', official: '쿨메신저 저장 확인', readWritten: '읽음 회신 전송',
  read: '읽음 상태 저장', wait: '저장 대기', error: '저장 오류', prepare: '발송 준비', reserved: '발신 기록 생성',
  submitted: '서버 전송 시도', failed: '발송 실패', unknown: '발송 결과 확인 필요', accepted: '서버 접수',
  sent: '보낸 쪽지함 반영', receipt: '읽음 회신 도착', confirmed: '읽음 회신 반영', duplicate: '이미 반영된 회신',
  unmatched: '회신과 발신 기록 불일치', early: '회신 도착 · 서버 접수 번호 대기', invalidReceipt: '회신 형식 오류',
  invalidAck: '발송 응답 형식 오류', invalidMemo: '수신 형식 오류', audit: '쪽지함 대조', ackError: '서버 접수 · PC 저장 오류'
}
const time = (at: number) => new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const issues = new Set<DeliveryStage>(['copyError', 'failed', 'unknown', 'wait', 'error', 'invalidReceipt', 'invalidMemo', 'invalidAck', 'unmatched', 'ackError'])

export function DeliveryDiagnostics({ directory }: { directory: MessengerDirectory }) {
  const [open, setOpen] = useState(false)
  const [report, setReport] = useState<DeliveryReport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(60)
  const summary = directory.delivery
  async function check() {
    setOpen(true)
    setBusy(true)
    setError(false)
    try { setReport(await window.coolcalendar.checkDelivery()) }
    catch { setError(true) }
    finally { setBusy(false) }
  }
  const query = filter.trim()
  const events = open && report ? report.events.filter(e => !query || String(e.memoId || '') === query || String(e.key || '') === query || labels[e.stage]?.includes(query)) : []
  return <>
    <div className="toggle-row">
      <div>
        <b>쪽지 송수신 진단</b>
        <span>쪽지가 오지 않거나 읽음 표시가 늦을 때 이 PC의 송수신 기록을 확인합니다.</span>
      </div>
      <button type="button" className="button secondary delivery-check" disabled={busy} aria-haspopup="dialog"
        title={directory.deliveryCheckFailed ? '이전 검사 실패' : summary ? `마지막 검사 ${time(summary.checkedAt)}` : undefined}
        onClick={() => void check()}>
        {busy ? '검사 중…' : '진단 실행'}
      </button>
    </div>
    {open && <Modal title="쪽지 송수신 진단" subtitle="현재 계정과 이 PC의 저장 기록을 확인합니다." onClose={() => setOpen(false)}
      headerActions={<button className="button secondary small" disabled={busy} onClick={() => void check()}>{busy ? '검사 중…' : '다시 검사'}</button>}>
      <div className="delivery-report">
        {error && <p role="alert">쪽지함을 대조하지 못했습니다. 잠시 후 다시 검사해 주세요.</p>}
        {report && <>
          <p>마지막 검사 {time(report.checkedAt)} · 최신 결과는 ‘다시 검사’를 눌러 확인하세요.</p>
          <div className="delivery-totals">
            {!report.managed && <><div>교무.zip에만<b>{report.localOnly}건</b></div><div>연결 대기<b>{report.nativeOnly}건</b></div></>}
            <div>발신 번호 미확인<b>{report.unconfirmed}건</b></div><div>저장 대기<b>{report.pending}건</b></div>
          </div>
          {report.managed && <p>교무.zip 전용 쪽지함입니다. 연결된 공식 쪽지함이 없어 두 앱 간 대조는 생략합니다.</p>}
          {report.stalled > 0 && <p role="alert">저장 대기 중 {report.stalled}건에서 오류가 발생했습니다.</p>}
          <p>새 쪽지는 저장 중에 잠시 차이가 날 수 있습니다. 서버 접수는 상대방의 읽음과 별개입니다. 발신 번호가 없으면 재전송 전에 수신자에게 확인하세요.</p>
          {report.discrepancies.length > 0 && <details><summary>확인할 쪽지 {report.discrepancies.length}건 · 번호로 기록 찾기</summary>
            <div className="delivery-diffs">{report.discrepancies.map(row => <button key={row.side + row.key} onClick={() => { setFilter(String(row.memoId || row.key)); setLimit(60) }}>
              {row.side === 'sent' ? '발신 PC' : row.side === 'local' ? '교무.zip' : '쿨메신저'} #{row.memoId || row.key}
            </button>)}</div></details>}
          <h3>처리 기록</h3>
          <p>기록 시작 후 최대 30일 · 최근 5,000개 단계만 보관합니다. 제목, 본문과 파일명은 기록하지 않습니다.</p>
          <input type="search" value={filter} aria-label="송수신 기록 찾기" placeholder="쪽지 번호, PC 번호 또는 처리 단계" onChange={event => { setFilter(event.target.value); setLimit(60) }}/>
          {!events.length && <p>일치하는 기록이 없습니다. 기록 시작 전 쪽지는 처리 과정을 조회할 수 없습니다.</p>}
          {events.slice(0,limit).map((e,index) => <div className="delivery-event" key={index}>
            <time>{time(e.at)}</time><b data-warning={issues.has(e.stage)}>{labels[e.stage]}</b>
            <span>{[e.memoId && '#' + e.memoId, e.key && 'PC ' + e.key, e.member && '계정 ' + e.member, e.count != null && e.count + (e.stage === 'audit' ? '건 차이' : '명')].filter(Boolean).join(' · ')}</span>
          </div>)}
          {events.length > limit && <button className="button secondary small" onClick={() => setLimit(current => current + 60)}>이전 기록 더 보기</button>}
        </>}
      </div>
    </Modal>}
  </>
}
