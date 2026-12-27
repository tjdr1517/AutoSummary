import test from 'node:test'
import assert from 'node:assert/strict'
import { compareDirectory, mergeDirectory, rosterPayload } from '../src/renderer/src/cool-roster.ts'

const contact = (key,name) => ({ key, name, displayName:name })
const saved = {
  source:'school.test', revision:1, updatedAt:'', usersVersion:'v1',
  groups:[{key:1,name:'교무부',published:true,memberKeys:[11]}],
  contacts:[{...contact(11,'김민수'), userId:'1', missing:false, excluded:false}],
  users:['김민수','동명','동명','유일','중복','미사용'].map((name,i)=>({ id:String(i+1), name, username:'staff'+i, department:'', active:i!==5 }))
}
test('두 명단에서 모두 유일한 활성 계정만 추천하고 기존 연결은 보존',()=>{
  const draft = mergeDirectory(saved,{source:saved.source, groups:saved.groups,
    contacts:['김민수','동명','유일','중복','중복','미사용'].map((name,i)=>contact(11+i,name))})
  const {rows} = compareDirectory(saved,draft)
  assert.deepEqual(rows.map(r=>r.status),['연결','동명이인','연결 추천','동명이인','동명이인','미연결'])
  assert.deepEqual(rows.filter(r=>r.candidate).map(r=>r.candidate.id),['4'])
  assert.equal(draft.contacts[2].userId,null)
  assert.equal(draft.groups[0].published,true)
})
test('비어 있거나 다른 서버의 명단을 거부하며 이름 변경·재등장 시 확인',()=>{
  const incoming = {source:saved.source, groups:[], contacts:[contact(12,'유일')]}
  for(const patch of [{source:'other'}, {contacts:[]}, {contacts:[...incoming.contacts,...incoming.contacts]}, {groups:saved.groups}]) {
    assert.throws(()=>mergeDirectory(saved,{...incoming,...patch}))
  }
  const missing = mergeDirectory(saved,incoming)
  assert.equal(missing.contacts[1].missing,true)
  assert.equal(missing.contacts[1].userId,'1')
  assert.equal(mergeDirectory(missing,saved).contacts[0].review,true)
  const renamed = mergeDirectory(saved,{...incoming,groups:[{...saved.groups[0],name:'새 그룹'}],contacts:[contact(11,'변경')]})
  assert.equal(renamed.contacts[0].review,true)
  assert.equal(renamed.groups[0].published,false)
  const payload = rosterPayload(renamed)
  assert.equal('users' in payload,false)
  assert.equal('review' in payload.contacts[0],false)
})
