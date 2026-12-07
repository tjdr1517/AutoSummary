import { useId, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { WorkIcon } from './work-icons'
import type { CollectionColumn } from '../../shared/school'

export type QuestionType = 'text' | 'select'
export type FormQuestion = {type:QuestionType; label:string; example:string; required:boolean; options:string[]}
export function newQuestion(type:QuestionType):FormQuestion {
  return {type, label:'', example:'', required:true, options:type==='select'?['','']:[]}
}
export function AnswerInputs({fields, values=[], onChange}: {
  fields:CollectionColumn[]; values?:string[]; onChange?:(values:string[])=>void
}):React.JSX.Element {
  const group=useId()
  function change(index:number,value:string):void {
    onChange?.(fields.map((_,i)=>i===index ? value : values[i] || ''))
  }
  return <div className="short-answer-inputs">{fields.map((field,i)=>{
    const title=field.label || `질문 ${i+1}`
    const heading=<>{title} <small>{field.required?'필수':'선택'}</small></>
    if(field.type==='select') return <fieldset className="answer-radio-group" key={i}>
      <legend>{heading}</legend>
      {field.options.map((option,n)=><label key={n}><input type="radio" name={group+'-'+i} disabled={!onChange}
        checked={Boolean(option) && values[i]===option} onChange={()=>change(i,option)}/>{option || `선택지 ${n+1}`}</label>)}
      {!field.required && onChange && values[i] && <button type="button" className="button secondary small" onClick={()=>change(i,'')}>선택 해제</button>}
    </fieldset>
    return <label key={i}><span>{heading}</span>
      <input type="text" aria-label={title} required={field.required} maxLength={500} readOnly={!onChange}
        tabIndex={onChange?undefined:-1} placeholder={field.example || '답변 입력'} value={values[i] || ''} onChange={e=>change(i,e.target.value)}/>
    </label>
  })}</div>
}

// A numeric list identifies the choices of one question.
type ReorderList = 'questions' | number
function moveItem<T>(items:T[],from:number,to:number):T[] {
  const reordered=[...items]
  const [item]=reordered.splice(from,1)
  reordered.splice(to,0,item)
  return reordered
}

export function TaskAnswerForm({questions,fields,onChange,allowShort,allowChoice,allowOptional,existing}: {
  questions:FormQuestion[]; fields:CollectionColumn[]; onChange:(questions:FormQuestion[])=>void
  allowShort:boolean; allowChoice:boolean; allowOptional:boolean; existing:boolean
}):React.JSX.Element {
  const [preview,setPreview]=useState(false)
  const builder=useRef<HTMLElement>(null)
  const [dragged,setDragged]=useState<{list:ReorderList;from:number}|null>(null)
  const [insertion,setInsertion]=useState<number|null>(null)
  const dragFormat='application/x-coolcalendar-form-item'
  const nextFocus=useRef<string|null>(null)
  useLayoutEffect(()=>{
    if(nextFocus.current===null) return
    builder.current?.querySelector<HTMLElement>(`[data-field="${nextFocus.current}"]`)?.focus()
    nextFocus.current=null
  },[questions])

  function addQuestion(type:QuestionType):void {
    nextFocus.current=`question-${questions.length}`
    onChange([...questions,newQuestion(type)])
  }
  function removeQuestion(index:number):void {
    nextFocus.current=questions.length===1?'add-first':`question-${Math.min(index,questions.length-2)}`
    onChange(questions.filter((_,i)=>i!==index))
  }
  function move(list:ReorderList,from:number,to:number):void {
    const count=list==='questions'?questions.length:questions[list].options.length
    if(from===to || to<0 || to>=count)return
    if(list==='questions'){
      nextFocus.current=`grip-${to}`
      onChange(moveItem(questions,from,to))
    }else{
      nextFocus.current=`option-grip-${list}-${to}`
      update(list,{options:moveItem(questions[list].options,from,to)})
    }
  }
  function finishDrag():void {
    setDragged(null)
    setInsertion(null)
  }
  function insertionAt(event:DragEvent<HTMLDivElement>):number {
    const rows=event.currentTarget.querySelectorAll(':scope > [data-reorder-row]')
    for(let i=0;i<rows.length;i++) {
      const rect=rows[i].getBoundingClientRect()
      if(event.clientY<rect.top+rect.height/2)return i
    }
    return rows.length
  }
  function listEvents(list:ReorderList) {
    function accepts(event:DragEvent<HTMLDivElement>):boolean {
      return dragged?.list===list && event.dataTransfer.types.includes(dragFormat)
    }
    return {
      onDragOver(event:DragEvent<HTMLDivElement>){
        if(!accepts(event))return
        event.preventDefault()
        event.dataTransfer.dropEffect='move'
        setInsertion(insertionAt(event))
      },
      onDragLeave(event:DragEvent<HTMLDivElement>){
        if(dragged?.list===list && !event.currentTarget.contains(event.relatedTarget as Node|null))setInsertion(null)
      },
      onDrop(event:DragEvent<HTMLDivElement>){
        if(!dragged || !accepts(event))return
        event.preventDefault()
        const slot=insertionAt(event)
        move(list,dragged.from,slot>dragged.from?slot-1:slot)
        finishDrag()
      }
    }
  }
  function rowMarkers(list:ReorderList,index:number,count:number) {
    const active=dragged?.list===list
    let marker:'before'|'after'|undefined
    if(active && insertion!==dragged.from && insertion!==dragged.from+1){
      if(insertion===index)marker='before'
      else if(insertion===count && index===count-1)marker='after'
    }
    return {'data-reorder-row':'','data-dragging':(active && dragged.from===index) || undefined,'data-insert':marker}
  }
  function grip(list:ReorderList,index:number) {
    const label=list==='questions'?`질문 ${index+1}`:`질문 ${list+1} 선택지 ${index+1}`
    return <button type="button" className="answer-grip" draggable
      data-field={list==='questions'?`grip-${index}`:`option-grip-${list}-${index}`}
      aria-label={`${label} 순서 변경`} aria-keyshortcuts="ArrowUp ArrowDown" title="순서 변경 · 드래그 또는 ↑ ↓"
      onDragStart={event=>{
        event.dataTransfer.effectAllowed='move'
        event.dataTransfer.setData(dragFormat,String(index))
        const row=event.currentTarget.parentElement
        if(row)event.dataTransfer.setDragImage(row,16,16)
        setDragged({list,from:index})
        setInsertion(null)
      }} onDragEnd={finishDrag}
      onKeyDown={event=>{
        if(event.key!=='ArrowUp' && event.key!=='ArrowDown')return
        event.preventDefault()
        move(list,index,index+(event.key==='ArrowUp'?-1:1))
      }}><WorkIcon name="grip" size={16}/></button>
  }
  function update(index:number, patch:Partial<FormQuestion>):void {
    onChange(questions.map((q,i)=>i===index ? {...q,...patch} : q))
  }
  function addOption(index:number):void {
    const options=questions[index].options
    nextFocus.current=`option-${index}-${options.length}`
    update(index,{options:[...options,'']})
  }

  return <section className="short-answer-builder" aria-label="응답 양식" ref={builder}>
    <header className="answer-form-heading"><h4>{preview?'응답 양식 미리보기':'응답 양식'}</h4>
      {!existing && fields.length>0 && <button type="button" className="answer-preview-toggle"
        onClick={()=>setPreview(!preview)}>{preview?'편집으로 돌아가기':'미리보기'}</button>}
    </header>
    {existing || preview ? <div className="short-answer-preview"><AnswerInputs fields={fields}/></div> :
      <div className="short-answer-questions" {...listEvents('questions')}>
        {questions.map((q,i)=><div key={i} className="short-answer-question" {...rowMarkers('questions',i,questions.length)}>
        <div className="answer-question-head">
          {questions.length>1 && grip('questions',i)}
          <span>질문 {i+1}</span><span className="answer-kind-name">{q.type==='select'?'선택형':'단답형'}</span>
          {allowOptional && <label><input type="checkbox" checked={q.required} onChange={e=>update(i,{required:e.target.checked})}/>필수</label>}
          <button type="button" className="answer-remove" title="질문 삭제" aria-label={`질문 ${i+1} 삭제`} onClick={()=>removeQuestion(i)}><WorkIcon name="trash" size={16}/></button>
        </div>
        <input className="answer-question-title" data-field={`question-${i}`} aria-label={`질문 ${i+1} 내용`}
          maxLength={60} value={q.label} placeholder="질문 내용" onChange={e=>update(i,{label:e.target.value})}/>
        {q.type==='text' ? <label className="answer-example"><span>답변 예시 <small>선택</small></span><input aria-label={`질문 ${i+1} 답변 예시`} maxLength={120}
          value={q.example} onChange={e=>update(i,{example:e.target.value})}/></label> :
          <div className="answer-choice-editor" {...listEvents(i)}>{q.options.map((option,n)=><div className="answer-option-row" key={n} {...rowMarkers(i,n,q.options.length)}>
            {grip(i,n)}
            <input data-field={`option-${i}-${n}`} aria-label={`질문 ${i+1} 선택지 ${n+1}`} placeholder={`선택지 ${n+1}`}
              maxLength={60} value={option} onChange={e=>update(i,{options:q.options.map((v,k)=>k===n?e.target.value:v)})}
              onKeyDown={e=>{
                if(e.key!=='Enter' || e.nativeEvent.isComposing || e.nativeEvent.keyCode===229)return
                e.preventDefault()
                if(n+1<q.options.length) builder.current?.querySelector<HTMLInputElement>(`[data-field="option-${i}-${n+1}"]`)?.focus()
                else if(option.trim() && q.options.length<30) addOption(i)
              }}/>
            {q.options.length>2 && <button type="button" className="answer-remove" title="선택지 삭제" aria-label={`질문 ${i+1} 선택지 ${n+1} 삭제`}
              onClick={()=>{nextFocus.current=`option-${i}-${Math.min(n,q.options.length-2)}`;update(i,{options:q.options.filter((_,k)=>k!==n)})}}><WorkIcon name="close" size={14}/></button>}
          </div>)}
            {q.options.length<30 && <button type="button" className="answer-add-option" onClick={()=>addOption(i)}><WorkIcon name="plus" size={14}/>선택지 추가</button>}
          </div>}
      </div>)}
        {(allowShort || allowChoice) && questions.length<20 && <div className="answer-question-add" role="group" aria-label="질문 추가">
          <span>질문 추가</span>
          {allowShort && <button type="button" data-field="add-first" onClick={()=>addQuestion('text')}><WorkIcon name="plus" size={14}/>단답형</button>}
          {allowChoice && <button type="button" onClick={()=>addQuestion('select')}><WorkIcon name="plus" size={14}/>선택형</button>}
        </div>}
      </div>}
  </section>
}
