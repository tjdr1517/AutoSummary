import { useEffect, useId, useRef } from 'react'
import { WorkIcon } from './work-icons'

export function TaskPrivacyHint(): React.JSX.Element {
  const id = useId()
  const tip = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pinned = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const show = (): void => { clearTimeout(timer.current); if (!tip.current?.matches(':popover-open')) tip.current?.showPopover() }
  const hide = (): void => { clearTimeout(timer.current); pinned.current=false; tip.current?.hidePopover() }
  const leave = (): void => {
    clearTimeout(timer.current)
    timer.current=setTimeout(()=>{if(!pinned.current && document.activeElement!==trigger.current)tip.current?.hidePopover()},150)
  }
  useEffect(()=>()=>clearTimeout(timer.current),[])
  return <span className="task-privacy-hint" onKeyDown={event=>{if(event.key==='Escape' && tip.current?.matches(':popover-open')){event.preventDefault();event.stopPropagation();hide()}}}>
    <button ref={trigger} type="button" className="task-privacy-trigger" aria-label="댓글·파일 공개 범위 안내" aria-describedby={id}
      onMouseEnter={show} onMouseLeave={leave} onFocus={show} onBlur={leave}
      onClick={()=>{if(pinned.current)hide();else{pinned.current=true;show()}}}><WorkIcon name="info" size={16}/></button>
    <div ref={tip} id={id} popover="auto" role="tooltip" className="task-privacy-tooltip" onMouseEnter={show} onMouseLeave={leave}
      onToggle={event=>{if(event.newState==='closed')pinned.current=false}}>
      <p><b>개별 대화:</b> 요청자와 해당 제출자만 공개</p>
      <p><b>전체 안내:</b> 제출 대상 모두에게 공개</p>
    </div>
  </span>
}
