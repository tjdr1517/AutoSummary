import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {CollectionSheet} from './src/CollectionSheet'
import './src/styles.css'
function Demo(){const[columns,setColumns]=useState<any[]>([{label:'첫째',type:'text',required:false,options:[]},{label:'둘째',type:'text',required:false,options:[]},{label:'셋째',type:'text',required:false,options:[]}]);const[rows,setRows]=useState<string[][]>([['','','']]);return <main style={{padding:30}}><button onClick={()=>{setColumns([...columns,{label:'넷째',type:'text',required:false,options:[]}]);setRows(rows.map(r=>[...r,'']))}}>열 추가 확인</button><CollectionSheet columns={columns} rows={rows} onChange={setRows}/><output aria-label="저장된 값">{JSON.stringify(rows)}</output></main>}
createRoot(document.getElementById('root')!).render(<Demo/> )
