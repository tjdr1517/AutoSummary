import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Modal } from './components'
import { WorkIcon } from './work-icons'

export function MessagePrintPreview({ printout, title, onClose }: {
  printout: HTMLElement; title: string; onClose: () => void
}): React.JSX.Element {
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [pageNumber, setPageNumber] = useState(1)
  const [renderedPage, setRenderedPage] = useState(0)
  const [fit, setFit] = useState<'page' | 'width'>('page')
  const [pixelWidth, setPixelWidth] = useState(0)
  const [printers, setPrinters] = useState<{ name: string; label: string }[]>([])
  const [destination, setDestination] = useState('')
  const [busy, setBusy] = useState<'print' | 'pdf' | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [outputError, setOutputError] = useState('')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sheetRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const zoomAnchor = useRef<{ fraction: number; clientY: number } | null>(null)

  useLayoutEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.devicePixelContentBoxSize?.[0]?.inlineSize ?? Math.round(entry.contentRect.width * window.devicePixelRatio)
      if (width > 0) setPixelWidth(width)
    })
    observer.observe(sheet, { box: 'device-pixel-content-box' })
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current
    const sheet = sheetRef.current
    if (fit === 'width' && anchor && sheet && scrollRef.current) {
      const rect = sheet.getBoundingClientRect()
      scrollRef.current.scrollTop += rect.top + anchor.fraction * rect.height - anchor.clientY
    }
    zoomAnchor.current = null
  }, [fit])

  useEffect(() => { scrollRef.current?.scrollTo(0, 0) }, [pageNumber])

  useEffect(() => {
    let active = true
    let loading: PDFDocumentLoadingTask | undefined
    document.body.append(printout)
    async function loadPreview(): Promise<void> {
      const [viewer] = await Promise.all([
        import('pdfjs-dist'), document.fonts.ready,
        ...Array.from(printout.querySelectorAll('img'), image => image.decode().catch(() => undefined))
      ])
      if (!active) return
      const data = await window.coolcalendar.previewReceivedMessage()
      if (!active) return
      viewer.GlobalWorkerOptions.workerSrc = workerUrl
      loading = viewer.getDocument({ data })
      const documentPdf = await loading.promise
      if (active) setPdf(documentPdf)
    }
    void loadPreview().catch(() => { if (active) setPreviewError('미리 보기를 열지 못했습니다. 닫은 뒤 다시 시도해 주세요.') })
    void window.coolcalendar.listMessagePrinters().then(items => {
      if (active) setPrinters(items)
    }).catch(() => { /* The system printer picker and PDF output remain available. */ })
    return () => {
      active = false
      printout.remove()
      void loading?.destroy()
    }
  }, [printout])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!pdf || !canvas || !pixelWidth) return
    let active = true
    let render: RenderTask | undefined
    void pdf.getPage(pageNumber).then(async page => {
      if (!active) return
      const viewport = page.getViewport({ scale: pixelWidth / page.getViewport({ scale: 1 }).width })
      const buffer = document.createElement('canvas')
      buffer.width = pixelWidth
      buffer.height = Math.round(viewport.height)
      render = page.render({ canvas: buffer, viewport })
      await render.promise
      if (!active) return
      canvas.width = buffer.width
      canvas.height = buffer.height
      canvas.getContext('2d')!.drawImage(buffer, 0, 0)
      setRenderedPage(pageNumber)
    }).catch(() => { if (active) setPreviewError('이 페이지를 표시하지 못했습니다. 닫은 뒤 다시 시도해 주세요.') })
    return () => { active = false; render?.cancel() }
  }, [pdf, pageNumber, pixelWidth])

  async function output(kind: 'print' | 'pdf'): Promise<void> {
    if (!pdf || busy || (kind === 'print' && !destination)) return
    setBusy(kind)
    setOutputError('')
    try {
      const done = kind === 'pdf'
        ? await window.coolcalendar.saveMessagePrintPdf(title, await pdf.getData())
        : await window.coolcalendar.printReceivedMessage(destination === 'system' ? null : destination.slice('printer:'.length))
      if (done) onClose()
    } catch {
      setOutputError(kind === 'pdf' ? 'PDF를 저장하지 못했습니다. 저장 위치를 확인해 주세요.' : '인쇄하지 못했습니다. 프린터 연결과 인쇄 설정을 확인해 주세요.')
    } finally { setBusy(null) }
  }

  const ready = !!pdf && renderedPage === pageNumber && !previewError
  const toolbar =
    <div className="message-preview-toolbar">
      <div className="message-preview-format"><WorkIcon name="file" size={16}/> A4</div>
      {pdf && (pdf.numPages === 1 ? <span className="message-preview-page-count">1쪽</span> :
        <nav aria-label="미리 보기 페이지">
          <button type="button" aria-label="이전 페이지" disabled={pageNumber === 1} onClick={() => setPageNumber(pageNumber - 1)}><WorkIcon name="chevronLeft" size={16}/></button>
          <select aria-label="페이지 선택" value={pageNumber} onChange={event => setPageNumber(Number(event.target.value))}>
            {Array.from({ length: pdf.numPages }, (_, i) => <option key={i} value={i + 1}>{i + 1}쪽</option>)}
          </select>
          <span>/ {pdf.numPages}쪽</span>
          <button type="button" aria-label="다음 페이지" disabled={pageNumber === pdf.numPages} onClick={() => setPageNumber(pageNumber + 1)}><WorkIcon name="chevronRight" size={16}/></button>
        </nav>)}
      <div className="message-preview-fit" role="group" aria-label="문서 배율">
        <button type="button" aria-pressed={fit === 'page'} onClick={() => setFit('page')}>한 쪽 보기</button>
        <button type="button" aria-pressed={fit === 'width'} onClick={() => setFit('width')}>너비 맞춤</button>
      </div>
    </div>
  const zoomLabel = fit === 'page' ? '이 위치를 확대해서 읽기' : '한 쪽 전체 보기'
  return <Modal title="인쇄 미리 보기" subtitle={title} headerActions={toolbar} size="large" onClose={() => { if (!busy) onClose() }}>
    <div className="message-preview-paper" ref={scrollRef} tabIndex={0} aria-label="쪽지 출력 미리 보기" aria-busy={!ready && !previewError}
      onKeyDown={event => {
        if (!pdf || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        setPageNumber(current => Math.max(1, Math.min(pdf.numPages, current + (event.key === 'ArrowLeft' ? -1 : 1))))
      }}>
      {previewError ? <p role="alert">{previewError}</p> : !renderedPage && <p role="status">미리 보기 준비 중…</p>}
      <button type="button" ref={sheetRef} className="message-preview-sheet" data-fit={fit} aria-label={zoomLabel} title={zoomLabel}
        disabled={!renderedPage || !!previewError} onClick={event => {
          if (fit === 'page') {
            const rect = event.currentTarget.getBoundingClientRect()
            const y = event.detail ? event.clientY : rect.top + rect.height / 2
            zoomAnchor.current = { fraction: (y - rect.top) / rect.height, clientY: y }
          }
          setFit(fit === 'page' ? 'width' : 'page')
        }}>
        <canvas ref={canvasRef} hidden={!renderedPage || !!previewError} role="img" aria-label={`${title}, ${renderedPage}쪽`}/>
      </button>
    </div>
    {outputError && <p className="message-preview-error" role="alert">{outputError}</p>}
    <footer className="message-preview-actions">
      <label><span>프린터</span>
        <select value={destination} disabled={!!busy} onChange={event => { setDestination(event.target.value); setOutputError('') }}>
          <option value="" disabled>프린터 선택</option>
          {printers.filter(printer => printer.name !== 'Microsoft Print to PDF').map(printer =>
            <option key={printer.name} value={`printer:${printer.name}`}>{printer.label}</option>)}
          <option value="system">시스템 인쇄 설정…</option>
        </select>
      </label>
      <div className="message-preview-output">
        <button type="button" className="button secondary" disabled={!ready || !!busy} onClick={() => void output('pdf')}>
          <WorkIcon name="download" size={16}/>{busy === 'pdf' ? '저장 중…' : 'PDF 저장'}
        </button>
        <button type="button" className="button primary" disabled={!ready || !destination || !!busy} onClick={() => void output('print')}>
          <WorkIcon name="printer" size={16}/>{busy === 'print' ? '처리 중…' : destination === 'system' ? '설정 열기' : '인쇄'}
        </button>
      </div>
    </footer>
  </Modal>
}
