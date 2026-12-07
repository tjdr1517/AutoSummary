import { Component, lazy, Suspense, useCallback, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { TaskDocument } from '../../shared/school'
import { checkDocument } from '../../../../school_server/document-format.mjs'
import { Modal } from './components'
import { confirmAction } from './confirmation'
import { schoolError } from './school-hooks'
import './task-document.css'

function editorFor(format: 'Word' | 'Hangul') {
  return lazy(() => {
    const editors = import.meta.glob<{default: ComponentType<DocumentEditorProps>}>('./{Word,Hangul}DocumentEditor.tsx')
    return editors[`./${format}DocumentEditor.tsx`]()
  })
}
const Word = editorFor('Word')
const Hangul = editorFor('Hangul')

class DocumentBoundary extends Component<{ children: ReactNode; onFailure: (message: string) => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onFailure('문서 편집기를 열 수 없습니다. 창을 닫고 파일을 다시 열어 주세요.') }
  render() { return this.state.failed ? null : this.props.children }
}

export function documentData(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 16384) parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)))
  return btoa(parts.join(''))
}

export interface DocumentEditorProps {
  name: string; bytes?: Uint8Array<ArrayBuffer>; readOnly: boolean
  ready: (save: (unchanged: boolean) => Promise<Uint8Array>) => void
  changed: () => void; fail: (message: string) => void
}

export function DocumentEditor({ initial, title, action, allowRename=false, onSave, onEdit, editDisabled=false, onClose }: {
  initial: TaskDocument; title: string; action?: string; allowRename?: boolean
  onSave?: (doc: TaskDocument) => Promise<void>; onEdit?: () => void; editDisabled?: boolean; onClose: () => void
}): React.JSX.Element {
  const [error,setError] = useState(''), [available,setAvailable] = useState(false), [busy,setBusy] = useState(false)
  const extension = initial.name.slice(initial.name.lastIndexOf('.'))
  const [filename,setFilename] = useState(initial.name.slice(0,-extension.length))
  const [modified,setModified] = useState(false)
  const renamed = allowRename && filename.trim() + extension !== initial.name
  const nameError = !allowRename ? '' : !filename.trim() ? '양식 이름을 입력해 주세요.'
    : /[\\/:*?"<>|\x00-\x1f]/.test(filename) ? '양식 이름에 사용할 수 없는 문자가 있습니다.' : ''
  const writer = useRef<(unchanged: boolean) => Promise<Uint8Array>>(undefined), dirty = useRef(false), saving = useRef(false)
  const pendingBytes = useRef<Uint8Array>(undefined)
  const bytes = useMemo(() => initial.data ? Uint8Array.from(atob(initial.data), ch => ch.charCodeAt(0)) : undefined, [initial])
  const ready = useCallback((save: (unchanged: boolean) => Promise<Uint8Array>) => { writer.current = save; setAvailable(true) }, [])
  const changed = useCallback(() => {
    dirty.current = true
    setModified(true)
    pendingBytes.current = undefined
  }, [])
  const fail = useCallback((message: string) => { setError(message); setAvailable(false) }, [])
  async function close() {
    if (saving.current) return
    if (onSave && (dirty.current || renamed) && !await confirmAction({ title:'작성 중인 문서를 닫을까요?', description:'저장하지 않은 문서 변경 사항이 사라집니다.', confirmLabel:'닫기', cancelLabel:'계속 작성', destructive:true })) return
    onClose()
  }
  async function save() {
    if (!writer.current || !onSave || nameError || saving.current) return
    saving.current = true; setBusy(true); setError('')
    try {
      // Reuse the exact file on retry, including ZIP timestamps, until the user edits again.
      const result = pendingBytes.current ?? await writer.current(!dirty.current)
      pendingBytes.current = result
      const name = allowRename ? filename.trim() + extension : initial.name
      checkDocument(name, result)
      await onSave({ ...initial, name, data: documentData(result) })
      onClose()
    } catch (e) { setError(schoolError(e)) }
    finally { saving.current = false; setBusy(false) }
  }
  const isWord = /\.docx$/i.test(initial.name)
  const Editor = isWord ? Word : Hangul
  return <Modal title={title} subtitle={initial.name} size="large" onClose={()=>void close()}>
    <div className="task-document-editor" inert={busy} onSubmit={e=>{e.stopPropagation();e.preventDefault()}}>
      <DocumentBoundary onFailure={fail}><Suspense fallback={null}>
        <Editor name={initial.name} bytes={bytes} readOnly={!onSave} ready={ready} changed={changed} fail={fail}/>
      </Suspense></DocumentBoundary>
      {!available && !error && <div className="word-editor-opening" role="status" aria-label={isWord ? 'Word 문서를 여는 중' : '한글 문서를 여는 중'}>
        <span className="spinner" aria-hidden="true"/>
      </div>}
    </div>
    <footer className="document-actions">
      {allowRename && <label className="document-name">양식 이름 <input aria-label="양식 이름" aria-invalid={Boolean(nameError)} aria-describedby={nameError ? 'document-name-error' : undefined} value={filename} maxLength={150} disabled={busy} onChange={e=>setFilename(e.target.value)}/>{extension}</label>}
      {nameError && <p id="document-name-error">{nameError}</p>}
      {!error && !nameError && <span className="document-state" role="status">{!onSave ? '읽기 전용' : modified || renamed ? '저장되지 않은 변경 사항' : ''}</span>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void close()}>닫기</button>
      {!onSave && onEdit && <button type="button" className="button primary" disabled={!available || editDisabled} onClick={onEdit}>수정하기</button>}
      {onSave && <button type="button" className="button primary" disabled={!available || busy || Boolean(nameError)} onClick={()=>void save()}>{busy?'저장 중…':action}</button>}
    </footer>
  </Modal>
}
