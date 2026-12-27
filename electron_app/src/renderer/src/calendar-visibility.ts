import { useEffect, useMemo, useState } from 'react'
import type { CalendarEvent } from '../../shared/types'

const storageKey='calendar.hiddenEvents.v1'
function readHidden():Set<string> {
  try {
    const ids:unknown=JSON.parse(localStorage.getItem(storageKey) || '[]')
    if(Array.isArray(ids))return new Set(ids.filter(id=>typeof id==='string'))
  } catch { /* Ignore invalid preferences. */ }
  return new Set()
}

export function useCalendarVisibility(events:CalendarEvent[],folder:string,schoolScope?:string) {
  const [ids,setIds]=useState(readHidden)
  useEffect(()=>{
    function reload(e:StorageEvent){if(!e.key || e.key===storageKey)setIds(readHidden())}
    window.addEventListener('storage',reload)
    return ()=>window.removeEventListener('storage',reload)
  },[])
  return useMemo(()=>{
    const key=(event:CalendarEvent)=>event.schoolEvent || event.filePath.startsWith('school-task:')
      ? JSON.stringify(['school',schoolScope,event.filePath])
      : JSON.stringify(['personal',folder,event.localUid || event.filePath])
    const hidden=(event:CalendarEvent)=>ids.has(key(event))
    function setHidden(items:CalendarEvent|CalendarEvent[],hide:boolean){
      const next=readHidden()
      for(const event of Array.isArray(items)?items:[items]){
        if(hide)next.add(key(event))
        else next.delete(key(event))
      }
      localStorage.setItem(storageKey,JSON.stringify([...next]))
      setIds(next)
    }
    return {visible:events.filter(event=>!hidden(event)),hidden:events.filter(hidden).sort((a,b)=>a.date.localeCompare(b.date)),setHidden,has:hidden}
  },[events,ids,folder,schoolScope])
}
