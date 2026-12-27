import { useState } from 'react'
import type { MessengerAccount, MessengerLoginInput } from '../../shared/types'
import { Modal } from './components'

export function MessengerAccountModal({ account, hasSavedPassword, initial, onClose, onLogin }: {
  account?: MessengerAccount
  hasSavedPassword?: boolean
  initial: boolean
  onClose: () => void
  onLogin: (input: MessengerLoginInput) => Promise<void>
}): React.JSX.Element {
  const [host, setHost] = useState(account?.host || '10.45.67.2')
  const [officeId, setOfficeId] = useState(account?.officeId ?? '')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)
  const [rememberPassword, setRememberPassword] = useState(true)
  const savedPassword = Boolean(hasSavedPassword && account && host === account.host && officeId === account.officeId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onLogin({ host, officeId, password, remember, rememberPassword, useSavedPassword: savedPassword && !password })
      onClose()
    } catch (reason) {
      setPassword('')
      setError((reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (?:Error:\s*)?/i, ''))
    } finally {
      setBusy(false)
    }
  }

  return <Modal title="쿨메신저 로그인" subtitle="젠투에서 사용하는 서버 주소와 계정으로 접속하세요." onClose={() => { if (!busy) onClose() }}>
    <form className="form-stack messenger-account-form modal-form" onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <div className="modal-form-body">
        <label><span>서버 주소</span><input value={host} onChange={(event) => setHost(event.target.value)} placeholder="젠투 로그인 화면의 서버 주소" required maxLength={253} autoCapitalize="none" spellCheck={false} disabled={busy} data-autofocus={!account?.host || undefined} /></label>
        <label><span>아이디</span><input value={officeId} onChange={(event) => setOfficeId(event.target.value)} required maxLength={128} autoComplete="username" autoCapitalize="none" spellCheck={false} disabled={busy} data-autofocus={Boolean(account?.host && !account.officeId) || undefined} /></label>
        <label><span>비밀번호</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required={!savedPassword} placeholder={savedPassword ? '저장된 비밀번호 사용' : undefined} maxLength={256} autoComplete="current-password" disabled={busy} data-autofocus={Boolean(account?.host && account.officeId) || undefined} /></label>
        <label className="checkbox-row"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} disabled={busy} /><span>이 PC에서 로그인 상태 유지</span></label>
        <label className="checkbox-row"><input type="checkbox" checked={rememberPassword || remember} disabled={busy || remember} onChange={event => setRememberPassword(event.target.checked)} /><span>이 PC에 비밀번호 저장</span></label>
      </div>
      {error && <div className="inline-alert error-alert" role="alert">{error}</div>}
      <footer className="modal-actions">
        <button type="button" className="button secondary" onClick={onClose} disabled={busy}>{initial ? '나중에' : '취소'}</button>
        <button type="submit" className="button primary" disabled={busy}>{busy ? '로그인 중…' : '로그인'}</button>
      </footer>
    </form>
  </Modal>
}
