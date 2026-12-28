import test from 'node:test'
import assert from 'node:assert/strict'
import { compareDirectory, importDirectory, legacyAssignments, mergeDirectory, rosterPayload, withOrganization } from '../src/renderer/src/cool-roster.ts'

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
test('전체 가져오기는 빈 부서와 유일한 계정을 자동 선택하고 제외·동명이인·복수 소속을 보존한다',()=>{
  const prior = {...saved, schoolGroupNames:['학교 그룹'],contacts:[...saved.contacts,
    {...contact(14,'중복'),userId:null,excluded:true,missing:false}]}
  const incoming = {source:saved.source,contacts:['김민수','유일','동명','중복','미사용'].map((name,i)=>contact(11+i,name)),
    groups:[...saved.groups,{key:0,name:'신설부',memberKeys:[11,12,13,14,15]}, {key:2,name:'빈 부서',memberKeys:[]},
      {key:3,name:'학교 그룹',memberKeys:[12]}, {key:4,name:'가'.repeat(61),memberKeys:[]}]}
  const draft = importDirectory(prior,incoming)
  assert.deepEqual(draft.departmentGroups,[1,0,2])
  assert.deepEqual(draft.contacts.map(c=>c.userId),['1','4',null,null,null])
  assert.equal(draft.contacts[3].excluded,true)
  assert.ok(draft.groups.every(g=>g.published))
  const hidden = {...draft,groups:draft.groups.map(g=>({...g,published:false}))}
  assert.ok(importDirectory(hidden,incoming).groups.every(g=>g.published))
  assert.ok(hidden.groups.every(g=>!g.published))
  const {rows} = compareDirectory(prior,draft)
  assert.deepEqual(rows[0].secondary,['신설부'])
  assert.deepEqual(rosterPayload({...draft,contacts:rows.map(r=>r.c)}).departments,[{key:11,groupKey:1},{key:12,groupKey:0}])
})
test('과목과 담임을 겸임하고 기존 주 소속이나 부서명을 우선한다',()=>{
  const groups = ['정보','1학년담임','교육정보부'].map((name,key)=>({name,key,memberKeys:[11]}))
  const draft = importDirectory(saved,{source:saved.source,groups,contacts:[contact(11,'김민수')]})
  const first = () => compareDirectory(saved,draft).rows[0]
  assert.equal(first().c.departmentKey,2)
  assert.deepEqual(first().secondary,['정보','1학년담임'])
  draft.users = [{...saved.users[0],department:'정보',secondary:['수동부','이전부'],importedSecondary:['이전부']}]
  assert.equal(first().c.departmentKey,undefined)
  assert.deepEqual(first().secondary,['수동부','1학년담임','교육정보부'])
  draft.contacts[0].departmentKey=1
  assert.deepEqual(first().secondary,['수동부','정보','교육정보부'])
})
test('이전 서버의 조직도 관리로 겸임을 추가하고 재시도해도 중복시키지 않는다',()=>{
  const groups = ['정보','교육정보부','3학년담임'].map((name,key)=>({name,key,memberKeys:[11]}))
  const result = {...saved,groups}
  const org = {version:'v', users:[{...saved.users[0],department:'교육정보부'}],units:[
    {kind:'department',name:'교육정보부',userIds:['1']},
    {kind:'department',name:'정보',userIds:['2'],secondaryIds:['3']},
    {kind:'department',name:'기존부',userIds:[],secondaryIds:['1']}]}
  const draft = {...result,departmentGroups:[0,1,2]}
  const changes = legacyAssignments(org,result,draft)
  assert.deepEqual(changes.units[0].secondaryIds,[])
  assert.deepEqual(changes.units[1].secondaryIds,['3','1'])
  assert.deepEqual(changes.units[3].secondaryIds,['1'])
  const updated = {...org,...changes}
  assert.deepEqual(legacyAssignments(updated,result,draft),changes)
  assert.deepEqual(withOrganization(result,updated).users[0].secondary,['정보','기존부','3학년담임'])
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
