import { useEffect, useId, useRef, useState } from 'react'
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
  const menuPrefix = useId()
  const section = useRef<HTMLElement>(null)
  const { attachments, linkUrl } = message
  const totalSize = attachments.every(file => file.size > 0) ? attachments.reduce((sum, file) => sum + file.size, 0) : 0
  const [busy, setBusy] = useState<number | 'all' | null>(null)
  const [batch, setBatch] = useState<MessageDownloadResult | null>(null)
  const [paths, setPaths] = useState<Record<number, string>>({})
  const [localFiles, setLocalFiles] = useState<{ path: string; expired: boolean }[]>()
  const [error, setError] = useState<{ target: number | 'link' | 'all'; text: string } | null>(null)
  useEffect(() => {
    if (!attachments.length || message.archiveScope) return
    let active = true
    let latest = 0
    const refreshPaths = (): void => {
      const request = ++latest
      void window.coolcalendar.getMessageAttachmentStatus(message.key, message.direction).then(value => {
        if (active && request === latest) setLocalFiles(value)
      }).catch(() => {
        if (active && request === latest) setLocalFiles(current => current ?? [])
      })
    }
    const target = section.current
    if (!target) return
    let unsubscribe: (() => void) | undefined
    const observer = new IntersectionObserver(entries => {
      if (!active || !entries.some(entry=>entry.isIntersecting)) return
      observer.disconnect()
      refreshPaths()
      unsubscribe = window.coolcalendar.on('attachment-paths-changed', refreshPaths)
    }, { rootMargin: '400px' })
    observer.observe(target)
    return () => { active = false; observer.disconnect(); unsubscribe?.() }
  }, [attachments.length, message.key, message.direction, message.filePath, message.archiveScope])

  function markExpired(failures: MessageDownloadResult['failures']): void {
    const expired = new Set(failures.filter(file => file.expired).map(file => file.index))
    if (expired.size) setLocalFiles(current => attachments.map((_, index) => ({
      path: current?.[index]?.path || '', expired: expired.has(index) || Boolean(current?.[index]?.expired)
    })))
  }

  const [archivedStatus, setArchivedStatus] = useState('')
  async function archiveFile(index:number): Promise<void> {
    const file = attachments[index]
    setBusy(index); setError(null); setArchivedStatus('')
    try {
      const success = await window.coolcalendar.school.request<boolean>(file.backup ? 'save-archive-file' : 'attach-archive-file',{
        mailbox:message.archiveMailbox, ref:message.archiveRef, index, name:file.name, size:file.backup?.size ?? file.size, digest:file.backup?.digest
      })
      if (success) setArchivedStatus(file.name + (file.backup ? ' 저장 완료' : ' 원본 연결 완료'))
    } catch(reason) { setError({target:index,text:schoolError(reason)}) }
    finally { setBusy(null) }
  }
  async function download(index: number, destination: 'default' | 'save-as' = 'default'): Promise<void> {
    setBusy(index)
    setError(null)
    try {
      const result = await window.coolcalendar.downloadMessageAttachments(message.key, message.direction, [index], destination)
      if (!result) return
      markExpired(result.failures)
      if (result.failures[0]?.expired) return
      if (result.failures.length) throw new Error(result.failures[0].reason)
      const path = result.savedPath
      if (path) setPaths(previous => ({ ...previous, [index]: path }))
    } catch (reason) { setError({ target: index, text: schoolError(reason) }) }
    finally { setBusy(null) }
  }
  async function reveal(target: number | 'all', path: string): Promise<void> {
    try { await window.coolcalendar.showItemInFolder(path) }
    catch (reason) { setError({ target, text: schoolError(reason) }) }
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
      const result = await window.coolcalendar.downloadMessageAttachments(message.key, message.direction, indices ?? downloadable, 'default')
      if (result) {
        markExpired(result.failures)
        setBatch(previous => indices && previous?.folder === result.folder
          ? { ...result, saved: previous.saved + result.saved, savedPath: result.savedPath ?? previous.savedPath }
          : result)
      }
    } catch (reason) { setError({ target: 'all', text: schoolError(reason) }) }
    finally { setBusy(null) }
  }

  const canDownload = !message.archiveScope && message.direction === 'recv' && Boolean(message.fileSessionId)
  const downloadable = attachments.flatMap((file, i) =>
    paths[i] || localFiles?.[i]?.path || file.localPath || canDownload ? [i] : [])
  const retryIndices = batch?.failures.filter(file => downloadable.includes(file.index)).map(file => file.index) ?? []
  const failures = new Map(batch?.failures.filter(file => !file.expired).map(failure => [failure.index, failure.reason]))
  return <section ref={section} className="message-attachments">
    {attachments.length > 0 && <div className="message-file-group">
      {!message.archiveScope && attachments.length > 1 && <button type="button" className="message-file-download-all" disabled={busy !== null || !downloadable.length || !localFiles}
        title="기본 저장 폴더에 첨부파일을 한꺼번에 저장" onClick={() => void downloadAll()}>
        <WorkIcon name="download" size={15}/>{busy === 'all' ? '저장 중…' : '전체 다운로드'}
      </button>}
      <details open className="message-file-list">
        <summary>첨부파일 <span>{attachments.length}개</span>
          {message.direction === 'recv' && totalSize > 0 && attachments.length > 1 && <span className="file-total-size">· {formatFileSize(totalSize)}</span>}
          <WorkIcon name="chevronDown" size={14}/>
        </summary>
        <ul>{attachments.map((attachment, index) => {
          const path = paths[index] || localFiles?.[index]?.path || attachment.localPath
          const checking = !message.archiveScope && !path && localFiles === undefined
          const downloading = busy === index
          const expired = !path && localFiles?.[index]?.expired
          const stored = Boolean(message.archiveScope && message.archiveMailbox && message.archiveRef && attachment.backup)
          const available = Boolean(path) || canDownload || stored
          const action = path ? '열기' : '다운로드'
          const unavailable = expired ? '기간 만료' : message.archiveMailbox ? '원본 미보관' : message.archiveScope ? '원본 쪽지에서 열기' : message.direction === 'send' ? '원본 파일 없음' : '다운로드 불가'
          const label = downloading ? '다운로드 중…' : checking ? '확인 중…' : available ? action : unavailable
          const type = fileType(attachment)
          const menuId = menuPrefix + '-' + index
          return <li key={`${attachment.name}-${index}`}>
            <div className="attachment-actions">
            <button type="button" className="attachment-file" disabled={checking || !available || downloading || (!path && busy !== null)}
              title={`${attachment.name} · ${label}`} onClick={() => stored ? void archiveFile(index) : path ? void open(index, path) : void download(index)}>
              <span className="message-file-type" data-color={type.color} aria-hidden="true"><WorkIcon name={type.icon} size={22}/></span>
              <span className="message-file-copy">
                <b className="message-file-name" dir="auto" title={attachment.name}>{attachment.name}</b>
                <span className="message-file-meta">
                  <span>{type.label}</span>
                  {attachment.size > 0 && <span>{formatFileSize(attachment.size)}</span>}
                  {(downloading || checking || (!available && !expired)) && <span className="message-file-status">{label}</span>}
                </span>
              </span>
              {available && <span className="message-file-action sr-only">{action}</span>}
            </button>
            {message.archiveScope && message.archiveMailbox && message.archiveRef && <button type="button" className="attachment-save" disabled={busy!==null}
              aria-label={attachment.name + (stored ? ' 원본 저장' : ' 원본 연결')} onClick={()=>void archiveFile(index)}>
              <WorkIcon name={stored ? 'download' : 'link'} size={16}/>{downloading ? '처리 중…' : stored ? '원본 저장' : '원본 연결'}</button>}
            {expired && <span className="attachment-expired" role="status" title="서버에서 파일을 찾지 못했습니다. 다시 다운로드할 수 있습니다.">서버에 파일 없음</span>}
            {!message.archiveScope && available && !checking && <>
              <div className="attachment-save-group"><button type="button" className="attachment-save" disabled={downloading || (!path && busy !== null)}
                title={path ? '파일 열기' : '기본 폴더에 다운로드'} aria-label={attachment.name + (path ? ' 파일 열기' : ' 다운로드')}
                onClick={() => path ? void open(index, path) : void download(index)}>
                {downloading ? <span className="spinner" aria-hidden="true"/> : <WorkIcon name={path ? 'externalLink' : 'download'} size={16}/>}
                <span>{downloading ? '저장 중' : action}</span>
              </button>
              <button type="button" className="attachment-options" disabled={busy !== null} title="파일 옵션" aria-label={attachment.name + ' 파일 옵션'} popoverTarget={menuId}><WorkIcon name="chevronDown" size={13}/></button></div>
              <div popover="auto" id={menuId} className="attachment-save-menu"><button type="button" onClick={event => {
                event.currentTarget.ownerDocument.getElementById(menuId)?.hidePopover()
                void download(index, 'save-as')
              }}>다른 이름으로 저장</button>
                {path && <button type="button" onClick={event => {
                  event.currentTarget.ownerDocument.getElementById(menuId)?.hidePopover()
                  void reveal(index, path)
                }}>폴더에서 보기</button>}
              </div>
            </>}
            </div>
            {paths[index] && <span className="sr-only" role="status">저장 완료</span>}
            {error?.target === index && <p className="message-file-error" role="alert">{error.text}</p>}
            {failures.has(index) && <p className="message-file-error">{failures.get(index)}</p>}
          </li>
        })}</ul>
      </details>
      {archivedStatus && <span role="status">{archivedStatus}</span>}
      {error?.target === 'all' && <p className="message-file-error" role="alert">{error.text}</p>}
      {batch && <div className="message-download-result">
        <span role="status" title={batch.folder}>{batch.saved}개 저장{batch.failures.length > 0 && ` · ${batch.failures.length}개 실패`}</span>
        {batch.savedPath && <button type="button" onClick={() => void reveal('all', batch.savedPath!)}>폴더에서 보기</button>}
        {retryIndices.length > 0 && <button type="button" disabled={busy !== null}
          onClick={() => void downloadAll(retryIndices)}>실패한 파일 다시 받기</button>}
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
