import { useEffect, useState } from 'react'
import type { Message, MessageAttachment, MessageDownloadResult } from '../../shared/types'
import { WorkIcon } from './work-icons'
import { schoolError } from './school-hooks'
import './message-attachments.css'

const fileTypes = [
  { extensions: ['hwp', 'hwpx'], label: '한글 문서', icon: 'file', color: 'document' },
  { extensions: ['doc', 'docx'], label: 'Word 문서', icon: 'file', color: 'document' },
  { extensions: ['xlsm'], label: '엑셀 매크로 문서', icon: 'spreadsheet', color: 'sheet' },
  { extensions: ['xlsx', 'xls', 'xlsb', 'csv', 'ods'], label: '스프레드시트', icon: 'spreadsheet', color: 'sheet' },
  { extensions: ['pptx', 'ppt', 'pptm', 'odp'], label: '프레젠테이션', icon: 'presentation', color: 'slides' },
  { extensions: ['pdf'], label: 'PDF 문서', icon: 'file', color: 'pdf' },
  { extensions: ['zip', '7z', 'rar'], label: '압축 파일', icon: 'archive', color: 'other' },
]

function fileType(file: MessageAttachment) {
  if (file.kind === 'image') return { label: '이미지', icon: 'image', color: 'image' }
  const extension = file.name.match(/[^.]\.([a-z\d]+)$/i)?.[1].toLowerCase()
  return fileTypes.find(type => extension && type.extensions.includes(extension)) ??
    { label: extension ? `${extension.toUpperCase()} 파일` : '파일', icon: 'file', color: 'other' }
}

export function MessageAttachments({ message }: { message: Message }): React.JSX.Element {
  const { attachments, linkUrl } = message
  const [busy, setBusy] = useState<number | 'all' | null>(null)
  const [batch, setBatch] = useState<MessageDownloadResult | null>(null)
  const [paths, setPaths] = useState<Record<number, string>>({})
  const [localPaths, setLocalPaths] = useState<string[]>()
  const [error, setError] = useState<{ target: number | 'link' | 'all'; text: string } | null>(null)
  useEffect(() => {
    if (!attachments.length || message.archiveScope) return
    let active = true
    let latest = 0
    const refreshPaths = (): void => {
      const request = ++latest
      void window.coolcalendar.getMessageAttachmentPaths(message.key, message.direction).then(value => {
        if (active && request === latest) setLocalPaths(value)
      }).catch(() => {
        if (active && request === latest) setLocalPaths([])
      })
    }
    refreshPaths()
    const unsubscribe = window.coolcalendar.on('attachment-paths-changed', refreshPaths)
    return () => { active = false; unsubscribe() }
  }, [attachments.length, message.key, message.direction, message.filePath, message.archiveScope])

  async function download(index: number): Promise<void> {
    setBusy(index)
    setError(null)
    try {
      const path = await window.coolcalendar.downloadMessageAttachment(message.key, index)
      setPaths(previous => ({ ...previous, [index]: path }))
    } catch (reason) { setError({ target: index, text: schoolError(reason) }) }
    finally { setBusy(null) }
  }
  async function open(target: number | 'link', path: string): Promise<void> {
    setError(null)
    try { await window.coolcalendar.openExternal(path) }
    catch (reason) { setError({ target, text: schoolError(reason) }) }
  }

  async function downloadAll(indices?: number[]): Promise<void> {
    setBusy('all')
    setError(null)
    try {
      const result = await window.coolcalendar.downloadMessageAttachments(message.key, message.direction, indices)
      if (result) {
        setBatch(previous => indices && previous?.folder === result.folder
          ? { ...result, saved: previous.saved + result.saved }
          : result)
      }
    } catch (reason) { setError({ target: 'all', text: schoolError(reason) }) }
    finally { setBusy(null) }
  }

  const canDownload = message.direction === 'recv' && Boolean(message.fileSessionId)
  const hasAvailable = canDownload || attachments.some((file, i) => paths[i] || localPaths?.[i] || file.localPath)
  const failures = new Map(batch?.failures.map(failure => [failure.index, failure.reason]))
  return <section className="message-attachments">
    {attachments.length > 0 && <div className="message-file-group">
      {!message.archiveScope && <button type="button" className="message-file-download-all" disabled={busy !== null || !hasAvailable}
        title="폴더를 선택해 첨부파일을 한꺼번에 저장" onClick={() => void downloadAll()}>
        <WorkIcon name="download" size={15}/>{busy === 'all' ? '저장 중…' : '전체 다운로드'}
      </button>}
      <details open className="message-file-list">
        <summary>첨부파일 <span>{attachments.length}개</span><WorkIcon name="chevronDown" size={14}/></summary>
        <ul>{attachments.map((attachment, index) => {
          const path = paths[index] || localPaths?.[index] || attachment.localPath
          const checking = !message.archiveScope && !path && localPaths === undefined
          const downloading = busy === index
          const available = Boolean(path) || canDownload
          const action = path ? '열기' : '다운로드'
          const unavailable = message.archiveScope ? '원본 쪽지에서 열기' : message.direction === 'send' ? '원본 파일 없음' : '다운로드 불가'
          const label = downloading ? '다운로드 중…' : checking ? '확인 중…' : available ? action : unavailable
          const type = fileType(attachment)
          const showAction = !path || downloading
          return <li key={`${attachment.name}-${index}`}>
            <button type="button" className="attachment-file" disabled={checking || !available || downloading || (!path && busy !== null)}
              title={`${attachment.name} · ${label}`} onClick={() => path ? void open(index, path) : void download(index)}>
              <span className="message-file-type" data-color={type.color} aria-hidden="true"><WorkIcon name={type.icon} size={22}/></span>
              <span className="message-file-copy">
                <b className="message-file-name" dir="auto">{attachment.name}</b>
                <span className="message-file-meta">
                  <span>{type.label}</span>
                  {attachment.size > 0 && <span>{formatFileSize(attachment.size)}</span>}
                  {showAction && <span className="message-file-status">{label}</span>}
                </span>
              </span>
              {available && !checking && !downloading && <span className="message-file-action">
                <WorkIcon name={path ? 'chevronRight' : 'download'} size={16}/>
                {!showAction && <span className="sr-only">열기</span>}
              </span>}
            </button>
            {error?.target === index && <p className="message-file-error" role="alert">{error.text}</p>}
            {failures.has(index) && <p className="message-file-error">{failures.get(index)}</p>}
          </li>
        })}</ul>
      </details>
      {error?.target === 'all' && <p className="message-file-error" role="alert">{error.text}</p>}
      {batch && <div className="message-download-result">
        <span role="status" title={batch.folder}>{batch.saved}개 저장{batch.failures.length > 0 && ` · ${batch.failures.length}개 실패`}</span>
        {batch.failures.length > 0 && <button type="button" disabled={busy !== null}
          onClick={() => void downloadAll(batch.failures.map(failure => failure.index))}>실패한 파일 다시 받기</button>}
      </div>}
    </div>}
    {linkUrl && <button type="button" className="message-attachment-link" title={linkUrl} onClick={() => void open('link', linkUrl)}>
      <WorkIcon name="link" size={15}/>메시지 링크 열기
    </button>}
    {error?.target === 'link' && <p className="message-file-error" role="alert">{error.text}</p>}
  </section>
}

function formatFileSize(bytes: number): string {
  if (!bytes) return '크기 정보 없음'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
