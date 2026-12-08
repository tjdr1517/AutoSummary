import type { UploadProgress } from '../../shared/upload-progress'

export function messageFileSize(bytes: number): string { return bytes < 1024 ? `${bytes}B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB` }

export function UploadMeter({ progress }: { progress: UploadProgress | null }): React.JSX.Element {
  const done = progress && progress.sent === progress.total
  const percent = progress && (progress.total ? Math.floor(progress.sent * 100 / progress.total) : 100)
  return <div className="upload-meter">
    <div><b title={progress?.name}>{progress ? progress.name : '첨부파일 준비 중…'}</b>
      {progress && <span>{messageFileSize(progress.sent)} / {messageFileSize(progress.total)} · {percent}%</span>}
    </div>
    <progress aria-label="첨부파일 전송률" max={100} value={percent ?? undefined}/>
    {done && <small role="status">서버 처리 중…</small>}
  </div>
}
