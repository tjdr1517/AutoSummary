import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {TaskEditor} from './src/TaskEditor'
import {TaskDetail} from './src/SchoolWorkspace'
import './src/styles.css'
import './src/school-hub.css'
import './src/select.css'
const users=[{id:'admin',name:'요청자',username:'admin',active:true,department:'교무부'},{id:'teacher',name:'김교사',username:'teacher',active:true,department:'1학년'},{id:'other',name:'이교사',username:'other',active:true,department:'2학년'}]
let task:any=null,responses:any[]=[],viewer='admin'
window.coolcalendar={school:{discardTaskFiles:async()=>{},request:async(action:string,input:any)=>{
 if(action==='create-task'){task={...input,id:'task',creatorId:'admin',version:1,comments:[],files:[],status:'todo',members:input.assigneeIds.map((id:string)=>({userId:id,role:'assignee',status:'todo'}))};return{id:'task'}}
 if(action==='save-task-collection'){responses=responses.filter(r=>r.userId!==viewer);responses.push({userId:viewer,rows:input.rows,version:input.responseVersion+1,updatedAt:new Date().toISOString()});task={...task,version:task.version+1,members:task.members.map((m:any)=>m.userId===viewer?{...m,status:'review'}:m)}}
 if(action==='task-collection'||action==='save-task-collection')return{title:task.title,columns:task.collectionColumns,responses:responses.filter(r=>viewer==='admin'||r.userId===viewer),members:task.members.filter((m:any)=>viewer==='admin'||m.userId===viewer).map((m:any)=>({...m,name:users.find(u=>u.id===m.userId)?.name}))}
 if(action==='export-task-collection')return{saved:true}
 return{}
}}} as any
function Demo(){const[editor,setEditor]=useState(true),[role,setRole]=useState('admin'),[revision,setRevision]=useState(0);viewer=role;return <main className="hub-content" style={{flexDirection:'column',height:'100vh',padding:20}}><div style={{display:'flex',gap:12}}><button onClick={()=>setRole('admin')}>요청자 보기</button><button onClick={()=>setRole('teacher')}>김교사 보기</button></div>{editor?<TaskEditor draftScope="collection-verify" users={users as any} user={users[0] as any} online taskCollection onClose={()=>{}} onSaved={async()=>setEditor(false)}/>:<TaskDetail key={role} page submissionConversations notifications={[]} onReadNews={async()=>{}} draftKey={`verify:${role}`} task={task} user={users.find(u=>u.id===role) as any} name={id=>users.find(u=>u.id===id)?.name||id} busy={false} online notice="" onClose={()=>{}} onEdit={()=>{}} act={async(fn)=>{await fn();setRevision(revision+1)}}/>}</main>}
createRoot(document.getElementById('root')!).render(<Demo/> )
