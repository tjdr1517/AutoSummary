import { useEffect, useRef, useState } from 'react'
import { Modal } from './components'
import { WorkIcon } from './work-icons'
import './attachment-image.css'

export const canPreviewImage = (name: string): boolean => /\.(?:png|jpe?g|gif|webp)$/i.test(name)

export function AttachmentImage({ id, name, source = 'channel' }: {
  id: string; name: string; source?: 'channel' | 'note'
}): React.JSX.Element {
  const target = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  const [zoom, setZoom] = useState(false)

  useEffect(() => {
    if (!target.current) return
    let active = true, objectUrl = ''
    setUrl('')
    setFailed(false)
    const observer = new IntersectionObserver(([entry]) => {
      if (!active || !entry.isIntersecting) return
      observer.disconnect()
      void window.coolcalendar.school.attachmentImage(source, id).then(({ bytes, type }) => {
        if (!active) return
        objectUrl = URL.createObjectURL(new Blob([bytes], { type }))
        setUrl(objectUrl)
      }).catch(() => { if (active) setFailed(true) })
    }, { rootMargin: '240px' })
    observer.observe(target.current)
    return () => {
      active = false
      observer.disconnect()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, source, attempt])

  const label = failed ? '미리보기 다시 시도' : url ? '크게 보기' : '사진 불러오는 중…'
  return <>
    <button type="button" ref={target} className="attachment-thumbnail" disabled={!failed && !url}
      title={label} aria-label={name + ' ' + label}
      onClick={() => failed ? setAttempt(n => n + 1) : setOpen(true)}>
      {url && !failed ? <img decoding="async" src={url} alt={name} onError={() => setFailed(true)}/>
        : <><WorkIcon name="image" size={22}/><span>{label}</span></>}
    </button>
    {open && url && <Modal title={name} size="large" onClose={() => { setOpen(false); setZoom(false) }}>
      <div className="attachment-viewer">
        <button type="button" aria-label={zoom ? '화면에 맞추기' : '원본 크기로 보기'}
          aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
          <img src={url} alt={name}/>
        </button>
      </div>
    </Modal>}
  </>
}
