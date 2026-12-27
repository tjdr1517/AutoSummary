import { useEffect, useRef } from 'react'
import { useStoredState } from './CollaborationTools'

export interface ActivityItem {
  row: string
  id?: string
  count?: number
  dot?: boolean
}

// Seeing a notification is independent of reading the message, completing a
// task, or explicitly acknowledging an announcement.
export function useActivityBadge(scope:string, active:boolean, online:boolean, items:ActivityItem[]) {
  const area=useRef<HTMLDivElement>(null)
  const [seen,save]=useStoredState<Record<string,number>>(scope+':seen-activity',{})
  let unread=0, dot=false
  for(const {row,id=row,count=1,dot:channel} of items){
    const remaining=count-(seen[id] || 0)
    if(remaining<=0)continue
    if(channel)dot=true
    else unread+=remaining
  }
  const signature=JSON.stringify(items)
  useEffect(()=>{
    // The startup cache deliberately omits notifications. Wait for live data before pruning.
    if(!online)return
    // Keep only current IDs and clamp aggregate mailbox counts after reads.
    let current=seen
    function record(visible:Set<string>) {
      const next:Record<string,number>={}
      for(const {row,id=row,count=1} of items){
        const value=visible.has(row)?count:Math.min(current[id] || 0,count)
        if(value>0)next[id]=value
      }
      if(Object.keys(next).length!==Object.keys(current).length || Object.keys(next).some(id=>next[id]!==current[id])){
        current=next
        save(next)
      }
    }
    record(new Set())
    const root=area.current
    if(!active || !root || !items.length)return
    const visible=new Set<Element>()
    function mark() {
      if(document.visibilityState!=='visible' || !root?.getClientRects().length)return
      record(new Set([...visible].map(el=>el.getAttribute('data-activity')!)))
    }
    const observer=new IntersectionObserver(entries=>{
      for(const e of entries){
        if(e.intersectionRatio>=0.5 && e.isIntersecting)visible.add(e.target)
        else visible.delete(e.target)
      }
      mark()
    },{threshold:0.5})
    const observe=()=>root.querySelectorAll('[data-activity]').forEach(el=>observer.observe(el))
    observe()
    // Additional pending notices are rendered on expansion.
    const changes=new MutationObserver(observe)
    changes.observe(root,{childList:true,subtree:true})
    document.addEventListener('visibilitychange',mark)
    return ()=>{
      observer.disconnect()
      changes.disconnect()
      document.removeEventListener('visibilitychange',mark)
    }
  },[scope,active,online,signature])
  return {area,unread,dot}
}
