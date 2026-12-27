import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readDepartmentPlan, applyDepartmentPlan } from '../src/renderer/src/department-plan.ts'

const users = [
  { id:'a', username:'staff01', name:'김유진', active:true },
  { id:'b', username:'staff02', name:'김유진', active:true },
  { id:'c', username:'staff03', name:'이민정', active:true },
  { id:'d', username:'staff04', name:'김수민', active:false }
]
const parse = text => readDepartmentPlan(text, users, ['교무부','연구부'])

test('paste accepts tab-separated active staff and handles Windows line endings', () => {
  const result = parse(' @staff02\t연구부 \r\n\r\n이민정\t교무부')
  assert.deepEqual(result.errors, [])
  assert.deepEqual([...result.updates], [['b','연구부'],['c','교무부']])
})

test('ambiguous names, repeated accounts, inactive users and malformed rows are flagged by line', () => {
  const result = parse('김유진\t연구부\nstaff01\t교무부\n@staff01\t교무부\n김수민\t교무부\nstaff02\t미등록\n이민정\t\nstaff03\t교무부\t추가')
  assert.equal(result.updates.size,0)
  assert.deepEqual(result.errors.map(e => e.split('행')[0]), ['1','3','4','5','6','7'])
})

test('one plan can swap departments and unassign while preserving groups and inactive staff', () => {
  const units = [
    { kind:'department', name:'교무부', userIds:['a','c','d'], original:{} },
    { kind:'department', name:'연구부', userIds:['b'] },
    { kind:'group', name:'위원회', userIds:['a','b','c'] }
  ]
  const next = applyDepartmentPlan(units, new Map([['a','연구부'],['b','교무부'],['c','']]))
  assert.deepEqual(next.map(u=>u.userIds), [['d','b'],['a'],['a','b','c']])
  assert.equal(next[0].original,units[0].original)
  assert.equal(next[2],units[2])
  assert.deepEqual(units[0].userIds,['a','c','d'])
})
