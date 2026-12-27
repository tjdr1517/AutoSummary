import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { DraftContext } from '../../shared/message-drafts'
import type { MessengerDirectory } from '../../shared/types'
import { ComposeMessageModal } from './components'
import { ConfirmationDialogHost } from './ConfirmationDialog'
import { MessageRichEditor } from './MessageRichEditor'
import './styles.css'
import './select.css'

function ComposePopup({ activated }: { activated: Promise<void> }): React.JSX.Element {
  const [context, setContext] = useState<DraftContext>()
  const [directory, setDirectory] = useState<MessengerDirectory>()
  const [error, setError] = useState('')
  const loading = useRef<Promise<DraftContext> | null>(null)
  useEffect(() => {
    let live = true
    document.body.classList.add('compose-popup')
    const off = window.coolcalendar.on('composer-directory', value => { if (live) setDirectory(value as MessengerDirectory) })
    loading.current ??= activated.then(() => window.coolcalendar.drafts.load())
    void loading.current.then(value => {
      if (!live) return
      document.documentElement.dataset.theme = value.appearance.uiTheme
      document.documentElement.dataset.font = value.appearance.uiFontFamily
      window.coolcalendar.setUiZoom(value.appearance.uiFontScale / 100)
      setDirectory(value.directory); setContext(value)
    }).catch(reason => { if (live) setError(String(reason)) })
    return () => { live = false; off(); document.body.classList.remove('compose-popup') }
  }, [activated])
  if (!context || !directory) return <div className="draft-loading">{error || '작성창을 여는 중…'}{error && <button onClick={() => void window.coolcalendar.drafts.close()}>닫기</button>}</div>
  const close = (): void => { void window.coolcalendar.drafts.close().catch(reason => setError(String(reason))) }
  return <ComposeMessageModal editor={MessageRichEditor} workspace={context} directory={directory} mailboxId={context.mailboxId} original={context.original} initialRecipientKey={context.recipientKey ?? context.recipientKeys?.[0]} onClose={close} onSent={close}/>
}

export function mount(activated: Promise<void>): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode><ComposePopup activated={activated}/><ConfirmationDialogHost/></StrictMode>
  )
}
