import type { PlanSource } from './calendar-document'
import type { Candidate, ReviewSort } from './calendar-import'

export type ReviewPosition={focus:number;adding:boolean;sort:ReviewSort;filter:number;query:string;collapsed:boolean}
export type ReviewSnapshot={
  id:string;updated:number;tab:'document'|'neis';target:string;rows:Candidate[];draft?:Candidate
  position?:ReviewPosition;filename:string;from:string;to:string
}
type DocumentData={source?:PlanSource;text:string}

// Keep the potentially large PDF separate from frequently edited review state.
function transaction<T>(write:boolean,run:(state:IDBObjectStore,documents:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('calendar-review-drafts',1)
    open.onupgradeneeded=()=>{
      open.result.createObjectStore('reviews')
      open.result.createObjectStore('documents')
    }
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result
      try{
        const tx=db.transaction(['reviews','documents'],write?'readwrite':'readonly')
        tx.onabort=()=>reject(tx.error || new Error('임시 저장 실패'))
        const request=run(tx.objectStore('reviews'),tx.objectStore('documents'))
        tx.oncomplete=()=>resolve(request.result)
      }catch(error){reject(error)}
      finally{db.close()}
    }
  })
}

export async function listReviews(scope:string):Promise<ReviewSnapshot[]>{
  const range=IDBKeyRange.bound([scope,''],[scope,'\uffff'])
  const items=await transaction(false,state=>state.getAll(range))
  return items.sort((a,b)=>b.updated-a.updated)
}
export function readDocument(scope:string,id:string):Promise<DocumentData|undefined>{
  return transaction(false,(_,documents)=>documents.get([scope,id]))
}
export function saveReview(scope:string,item:ReviewSnapshot,doc?:DocumentData){
  return transaction(true,(state,documents)=>{
    if(doc)documents.put(doc,[scope,item.id])
    return state.put(item,[scope,item.id])
  })
}
export function deleteReview(scope:string,id:string){
  return transaction(true,(state,documents)=>{
    documents.delete([scope,id])
    return state.delete([scope,id])
  })
}
