import { useEffect, useId, useRef, useState } from 'react'
import { Modal } from './components'
import { cropBounds, type CropPosition } from './profile-crop'

export interface CropPhoto { image: HTMLImageElement; position: CropPosition }

export async function loadProfilePhoto(file: File): Promise<CropPhoto> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('5MB 이하의 JPG, PNG, WebP 사진을 선택해 주세요.')
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('사진을 읽을 수 없습니다.'))
    reader.readAsDataURL(file)
  })
  const image = new Image(); image.src = dataUrl
  try { await image.decode() } catch { throw new Error('사진을 열 수 없습니다. 다른 파일을 선택해 주세요.') }
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('사진 해상도가 너무 큽니다. 크기를 줄여 다시 선택해 주세요.')
  return { image, position: { x: image.naturalWidth / 2, y: image.naturalHeight / 2, zoom: 1 } }
}

function draw(canvas: HTMLCanvasElement, image: HTMLImageElement, position: CropPosition): void {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('사진을 변환할 수 없습니다.')
  const crop = cropBounds(image.naturalWidth, image.naturalHeight, position)
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, crop.x, crop.y, crop.size, crop.size, 0, 0, canvas.width, canvas.height)
}

export function ProfilePhotoCropper({ photo, onCancel, onApply }: { photo: CropPhoto; onCancel: () => void; onApply: (avatar: string, photo: CropPhoto) => void }): React.JSX.Element {
  const { image } = photo
  const [position, setPosition] = useState(photo.position), [dragging, setDragging] = useState(false), [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null), preview = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; position: CropPosition; ratio: number } | null>(null)
  const hintId = useId()
  const normalize = (value: CropPosition): CropPosition => cropBounds(image.naturalWidth, image.naturalHeight, value).position
  useEffect(() => {
    try { if (canvas.current) draw(canvas.current, image, position); if (preview.current) draw(preview.current, image, position) }
    catch (reason) { setError(reason instanceof Error ? reason.message : '사진을 표시할 수 없습니다.') }
  }, [image, position])
  function apply(): void {
    try {
      const output = document.createElement('canvas'); output.width = output.height = 192
      draw(output, image, position)
      onApply(output.toDataURL('image/png'), { image, position })
    } catch { setError('사진을 변환할 수 없습니다. 다른 사진을 선택해 주세요.') }
  }
  return <Modal title="프로필 사진 조정" subtitle="사진을 움직이고 확대해서 원하는 부분을 맞춰 주세요." onClose={onCancel}>
    <div className="school-crop-editor">
      <div className={`school-crop-frame${dragging ? ' dragging' : ''}`}>
        <canvas ref={canvas} width={640} height={640} tabIndex={0} role="group" aria-label="사진 위치 조정" aria-describedby={hintId}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return
            event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, position, ratio: cropBounds(image.naturalWidth, image.naturalHeight, position).size / event.currentTarget.getBoundingClientRect().width }
            setDragging(true)
          }}
          onPointerMove={event => {
            const start = drag.current
            if (!start || start.id !== event.pointerId) return
            setPosition(normalize({ ...start.position, x: start.position.x - (event.clientX - start.x) * start.ratio, y: start.position.y - (event.clientY - start.y) * start.ratio }))
          }}
          onPointerUp={event => { if (drag.current?.id === event.pointerId) { drag.current = null; setDragging(false); event.currentTarget.releasePointerCapture(event.pointerId) } }}
          onPointerCancel={() => { drag.current = null; setDragging(false) }} onLostPointerCapture={() => { drag.current = null; setDragging(false) }}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
            event.preventDefault(); event.stopPropagation()
            const step = cropBounds(image.naturalWidth, image.naturalHeight, position).size * (event.shiftKey ? 0.1 : 0.02)
            setPosition(value => normalize({ ...value, x: value.x + (event.key === 'ArrowLeft' ? step : event.key === 'ArrowRight' ? -step : 0), y: value.y + (event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0) }))
          }} />
        <span className="school-crop-grid" aria-hidden="true" />
      </div>
      <p id={hintId} className="work-help">사진을 드래그해 이동하세요. 방향키로도 미세 조정할 수 있습니다.</p>
      <div className="school-crop-controls"><label>확대·축소 <output>{Math.round(position.zoom * 100)}%</output><input type="range" aria-label="사진 확대·축소" min={1} max={4} step={0.01} value={position.zoom} onChange={event => setPosition(normalize({ ...position, zoom: Number(event.target.value) }))} /></label><button type="button" className="button secondary" onClick={() => setPosition({ x: image.naturalWidth / 2, y: image.naturalHeight / 2, zoom: 1 })}>처음으로</button></div>
      <div className="school-crop-preview"><canvas ref={preview} width={192} height={192} role="img" aria-label="프로필 사진 미리보기" /><div><b>미리보기</b><p>이 범위가 프로필 사진에 표시됩니다.</p></div></div>
      {error && <p className="work-form-error" role="alert">{error}</p>}
      <div className="school-profile-footer"><button type="button" className="button secondary" onClick={onCancel}>취소</button><button type="button" className="button primary" disabled={Boolean(error)} onClick={apply}>이 범위로 적용</button></div>
    </div>
  </Modal>
}
