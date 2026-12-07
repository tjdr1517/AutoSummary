import { useState } from 'react'
import { IMPORTANT_ARCHIVE, type MessageArchiveFolder, type MessageArchiveSelection } from '../../shared/types'
import { Modal } from './components'
import { WorkIcon } from './work-icons'
import { schoolError } from './school-hooks'
import './message-archives.css'

export function MessageArchivePicker({ folders, selectedIds, onClose, onSave }: {
  folders: MessageArchiveFolder[]
  selectedIds: string[]
  onClose: () => void
  onSave: (selection: MessageArchiveSelection) => Promise<void>
}): React.JSX.Element {
  const [previous] = useState(selectedIds)
  const [checked, setChecked] = useState(new Set(previous))
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changed = name !== null || checked.size !== previous.length || previous.some(id => !checked.has(id))
  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (busy || !changed) return
    setBusy(true)
    setError('')
    try { await onSave({ folderIds: [...checked], previous, newFolderName: name?.trim() }); onClose() }
    catch (reason) { setError(schoolError(reason)); setBusy(false) }
  }
  return <Modal title="쪽지 보관" subtitle="선택한 보관함에 쪽지를 저장합니다. 다른 PC에서도 같은 계정으로 열어볼 수 있습니다." size="small" onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={save} className="mail-archive-form">
      <fieldset disabled={busy} aria-label="보관함 선택">
        {folders.map(folder => <label className="mail-archive-option" key={folder.id}>
          <WorkIcon name={folder.id === IMPORTANT_ARCHIVE ? 'star' : 'archive'} size={17}/>
          <span>{folder.name}</span><input type="checkbox" checked={checked.has(folder.id)} onChange={event => {
            const next = new Set(checked)
            if (event.target.checked) next.add(folder.id)
            else next.delete(folder.id)
            setChecked(next)
          }}/>
        </label>)}
      </fieldset>
      {name === null ? <button type="button" className="mail-archive-new" disabled={busy} onClick={() => setName('')}><WorkIcon name="plus" size={15}/>새 보관함 만들기</button> :
        <div className="mail-archive-create"><label className="mail-archive-name">새 보관함 이름<input autoFocus maxLength={40} required value={name} disabled={busy} onChange={event => { setName(event.target.value); setError('') }} /></label>
          <button type="button" className="button secondary small" disabled={busy} onClick={() => { setName(null); setError('') }}>접기</button></div>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <footer className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>취소</button>
        <button type="submit" className="button primary" disabled={busy || !changed || (name !== null && !name.trim())}>{busy ? '저장 중…' : '저장'}</button></footer>
    </form>
  </Modal>
}
