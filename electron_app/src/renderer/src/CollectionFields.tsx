import { useRef, useState } from 'react'
import type { CollectionColumn } from '../../shared/school'
import { CollectionSheet } from './CollectionSheet'
import { columnLetter, parseSheetClipboard } from './sheet-utils'
import './task-collection.css'

const formats = [{id:'text',name:'글자',hint:'이름·내용'}, {id:'number',name:'숫자',hint:'수량·금액'}, {id:'date',name:'날짜',hint:'연-월-일'}, {id:'select',name:'선택지',hint:'목록 선택'}] as const
export function CollectionFields({ columns, onChange, disabled, schemaLocked=false }: { columns: CollectionColumn[]; onChange: (v: CollectionColumn[]) => void; disabled: boolean; schemaLocked?: boolean }): React.JSX.Element {
  const root=useRef<HTMLDivElement>(null)
  const [error,setError]=useState(''),[preview,setPreview]=useState(false)
  const [removed,setRemoved]=useState<{column:CollectionColumn;index:number}|null>(null)
  const [previewRows,setPreviewRows]=useState<string[][]>([])
  const locked=disabled||schemaLocked
  function update(i:number,patch:Partial<CollectionColumn>):void {onChange(columns.map((c,j)=>j===i?{...c,...patch}:c));setError('')}
  function focus(i:number):void {requestAnimationFrame(()=>{const input=root.current?.querySelector<HTMLInputElement>(`[data-column-name="${i}"]`);input?.focus();input?.select();input?.scrollIntoView({block:'nearest',inline:'nearest'})})}
  function add():void {if(locked||columns.length>=20)return;onChange([...columns,{label:'',type:'text',required:false,options:[]}]);setPreviewRows([]);focus(columns.length)}
  function remove(i:number):void {if(locked||columns.length===1)return;setRemoved({column:columns[i],index:i});onChange(columns.filter((_,j)=>j!==i));setPreviewRows([])}
  function paste(event:React.ClipboardEvent,i:number):void {
    if(locked)return
    const text=event.clipboardData.getData('text/plain');if(!/[\t\r\n]/.test(text))return
    event.preventDefault();const rows=parseSheetClipboard(text)
    if(rows.length!==1){setError('열 이름 한 줄만 복사해 주세요.');return}
    const labels=rows[0]
    if(i+labels.length>20||labels.some(v=>!v.trim()||v.trim().length>60)){setError('열은 최대 20개, 이름은 빈칸 없이 60자 이내로 입력해 주세요.');return}
    const next=columns.map(c=>({...c}));while(next.length<i+labels.length)next.push({label:'',type:'text',required:false,options:[]})
    labels.forEach((label,j)=>{next[i+j].label=label.trim()});onChange(next);setError('');setPreviewRows([]);focus(i+labels.length-1)
  }
  const duplicates=columns.map(c=>columns.filter(other=>other.label.trim()===c.label.trim()).length>1&&Boolean(c.label.trim()))
  return <div ref={root} className="collection-builder">
    <div className="collection-builder-toolbar"><div className="collection-builder-heading"><h3>취합표 <small>{columns.length}개 열</small></h3><p>{schemaLocked?'예시 값은 바로 수정할 수 있습니다. 기존 제출 자료는 유지됩니다.':'열 이름을 입력하거나 엑셀의 제목 행을 붙여넣으세요.'}</p></div><div>{removed&&<button type="button" className="button secondary small" disabled={locked||columns.length>=20} onClick={()=>{const next=[...columns];next.splice(Math.min(removed.index,next.length),0,removed.column);onChange(next);setRemoved(null);setPreviewRows([])}}>열 삭제 취소</button>}<button type="button" className="button secondary small" aria-pressed={preview} onClick={()=>setPreview(v=>!v)}>{preview?'미리보기 닫기':'입력 화면 미리보기'}</button>{!schemaLocked&&<button type="button" className="button primary small" disabled={locked||columns.length>=20} onClick={add}>+ 열 추가</button>}</div></div>
    {error&&<p className="work-form-error" role="alert">{error}</p>}
    <div className="collection-builder-scroll"><table className="collection-builder-table" aria-label="취합표 항목 설정"><thead><tr><th className="builder-row-label"/>{columns.map((c,i)=><th key={i}><div className="builder-column-id"><span>{columnLetter(i)}</span><button type="button" disabled={locked||columns.length===1} aria-label={`${columnLetter(i)}열 삭제`} title="열 삭제" onClick={()=>remove(i)}>×</button></div></th>)}</tr></thead><tbody>
      <tr className="builder-name-row"><th scope="row">열 이름</th>{columns.map((c,i)=><td key={i}><input data-column-name={i} aria-label={`${columnLetter(i)}열 이름`} aria-invalid={duplicates[i]||undefined} disabled={locked} required maxLength={60} value={c.label} placeholder={`항목 ${i+1}`} onChange={e=>update(i,{label:e.target.value})} onPaste={e=>paste(e,i)} onKeyDown={e=>{if(e.nativeEvent.isComposing)return;if(e.key==='Enter'){e.preventDefault();if(i+1<columns.length)focus(i+1);else add()}else if(e.key==='Tab'&&!e.shiftKey&&i+1<columns.length){e.preventDefault();focus(i+1)}else if(e.key==='Tab'&&e.shiftKey&&i>0){e.preventDefault();focus(i-1)}}}/>{duplicates[i]&&<small className="builder-field-error">이름이 중복됩니다.</small>}</td>)}</tr>
      <tr><th scope="row">입력 형식</th>{columns.map((c,i)=><td key={i}><select aria-label={`${columnLetter(i)}열 입력 형식`} disabled={locked} value={c.type} onChange={e=>update(i,{type:e.target.value as CollectionColumn['type']})}>{formats.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></td>)}</tr>
      {columns.some(c=>c.type==='select')&&<tr><th scope="row">선택지<small className="builder-row-hint">쉼표로 구분</small></th>{columns.map((c,i)=><td key={i}>{c.type==='select'?<input aria-label={`${columnLetter(i)}열 선택지`} disabled={locked} required value={c.options.join(',')} placeholder="신청, 미신청" onChange={e=>update(i,{options:e.target.value.split(',')})}/>:<span className="builder-empty">—</span>}</td>)}</tr>}
      <tr><th scope="row">예시 값<small className="builder-row-hint">안내만 표시</small></th>{columns.map((c,i)=><td key={i}><input aria-label={`${columnLetter(i)}열 예시 값`} disabled={disabled} maxLength={120} value={c.example||''} placeholder="선택 · 예: 1학년 1반" onChange={e=>update(i,{example:e.target.value})}/></td>)}</tr>
      <tr><th scope="row">필수 입력</th>{columns.map((c,i)=><td key={i}><label className="builder-required"><input type="checkbox" aria-label={`${columnLetter(i)}열 필수 입력`} disabled={locked} checked={c.required} onChange={e=>update(i,{required:e.target.checked})}/><span>{c.required?'필수':'선택'}</span></label></td>)}</tr>
    </tbody></table></div>
    <div className="collection-builder-foot"><span>예시는 빈칸 안내로만 표시되며 제출되지 않습니다. · 최대 20열 · 1인당 100행</span><span>등록 후 열 이름과 입력 형식은 고정됩니다.</span></div>
    {preview&&<div className="collection-builder-preview"><div><b>제출자가 작성할 화면</b><span>여기에 입력한 값은 저장·제출되지 않습니다.</span></div><CollectionSheet label="입력 미리보기" columns={columns.map((c,i)=>({...c,label:c.label||`항목 ${i+1}`}))} rows={previewRows.map(row=>columns.map((_,i)=>row[i]||''))} onChange={setPreviewRows} minRows={1} maxRows={6}/></div>}
  </div>
}
