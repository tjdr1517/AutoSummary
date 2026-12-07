import { useSyncExternalStore } from 'react'
import { Modal } from './components'
import { confirmationSnapshot, settleConfirmation, subscribeConfirmation } from './confirmation'
import './confirmation.css'

export function ConfirmationDialogHost(): React.JSX.Element | null {
  const request = useSyncExternalStore(subscribeConfirmation, confirmationSnapshot)
  if (!request) return null
  const decide = (value: boolean): void => settleConfirmation(request.id, value)
  return <Modal key={request.id} title={request.title} subtitle={request.description} size="small" onClose={() => decide(false)}>
    <div className={`confirmation-content ${request.destructive ? 'destructive' : ''}`}>
      {request.subject && <div className="confirmation-subject"><span>대상</span><p>{request.subject}</p></div>}
      <footer className="confirmation-actions">
        <button type="button" className="button secondary" data-autofocus onClick={() => decide(false)}>{request.cancelLabel || '취소'}</button>
        <button type="button" className={`button ${request.destructive ? 'danger' : 'primary'}`} onClick={() => decide(true)}>{request.confirmLabel}</button>
      </footer>
    </div>
  </Modal>
}
