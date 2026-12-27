import test from 'node:test'
import assert from 'node:assert/strict'
import { filterRecipients, recipientIndex, recipientGroups, toggleRecipients } from '../src/renderer/src/message-recipients.ts'

const person = (key, name) => ({ key, name, displayName: name, role: '', extension: '', status: 'online' })
const directory = { currentUserKey: 1, contacts: [person(1, '본인'), person(2, '가영'), person(3, '나영'), person(4, '다영')], groups: [
  { key: 10, name: '교무부', memberKeys: [1, 2, 3, 999] },
  { key: 20, name: '연구부', memberKeys: [3] }
] }

test('organization selection excludes self and stale members and keeps ungrouped contacts', () => {
  const result = recipientGroups(directory, '')
  assert.deepEqual(result.contacts.map(p => p.key), [2, 3, 4])
  assert.deepEqual(result.groups.map(g => g.contacts.map(p => p.key)), [[2, 3], [3], [4]])
})
test('picker follows directory group and member order, including after search', () => {
  const roster = { ...directory, contacts: [person(6, '하늘'), ...directory.contacts, person(5, '가람')],
    groups: [{ key: 20, name: '연구부', memberKeys: [3, 1, 2, 3, 999] }, directory.groups[0]] }
  const groups = recipientGroups(roster, '').groups
  assert.deepEqual(groups.map(g => g.name), ['연구부', '교무부', '기타 구성원'])
  assert.deepEqual(groups.map(g => g.visible.map(p => p.key)), [[3, 2], [2, 3], [6, 4, 5]])
  assert.deepEqual(recipientGroups(roster, '영').groups[0].visible.map(p => p.key), [3, 2])
})
test('search by organization returns the whole group; person search preserves full group selection', () => {
  assert.deepEqual(recipientGroups(directory, '교무').groups.map(g => g.visible.map(p => p.key)), [[2, 3]])
  const group = recipientGroups(directory, '가영').groups[0]
  assert.deepEqual(group.visible.map(p => p.key), [2])
  assert.deepEqual(group.contacts.map(p => p.key), [2, 3])
  assert.equal(recipientGroups(directory, '없는이름').groups.length, 0)
  assert.equal(recipientGroups({ ...directory, groups: [] }, '').groups[0].contacts.length, 3)
})
test('bulk selections merge overlapping organizations and preserve unrelated recipients on deselection', () => {
  assert.deepEqual(toggleRecipients([4], [2, 3]), [4, 2, 3])
  assert.deepEqual(toggleRecipients([4, 2], [2, 3]), [4, 2, 3])
  assert.deepEqual(toggleRecipients([4, 2, 3], [2, 3]), [4])
  assert.deepEqual(toggleRecipients([2, 3], [2, 3, 4]), [2, 3, 4])
  assert.deepEqual(toggleRecipients([2, 3, 4], [2, 3, 4]), [])
  assert.deepEqual(toggleRecipients([4], []), [4])
})

test('initials, mixed syllables, literal punctuation, roles, groups and extensions are searchable', () => {
  const roster = { ...directory, contacts: [person(1,'본인'), { ...person(2,'김민수'), role:'돌봄(A)', extension:'729' }, person(3,'김명순')] }
  const search = input => recipientGroups(roster, input).groups[0]?.visible.map(p => p.key) ?? []
  for (const query of ['ㄱㅁㅅ', 'ᄀᄆᄉ', '김ㅁㅅ', ' ㄱㅁ부 ']) assert.deepEqual(search(query), [2,3])
  for (const query of ['ㄱ민ㅅ', 'ㄷㅂ(a)', '729', '교무부 김민', '김민수'.normalize('NFD')]) assert.deepEqual(search(query), [2])
  for (const query of ['김.*', 'ㄱ[', 'ㄱ+', 'ㅂㅇ']) assert.deepEqual(search(query), [])
})

test('favorites and recent recipients filter within the roster while preserving order and excluding self', () => {
  const index = recipientIndex(directory, true)
  const shortcuts = {favoriteKeys:[1,4,3,999,3], recentKeys:[999,1,3,2,3]}
  const lookup = (view, search = '') => filterRecipients(index, search, view, shortcuts)[0]?.visible.map(p => p.key) ?? []
  assert.deepEqual(lookup('favorites'), [4,3])
  assert.deepEqual(lookup('recent'), [3,2])
  assert.deepEqual(lookup('favorites','ㅇㄱㅂ'), [3])
  assert.deepEqual(lookup('recent','ㄱㅇ'), [2])
  assert.deepEqual(lookup('recent','다영'), [])
  assert.deepEqual(index.contacts.map(p=>p.key), [1,2,3,4])
})

test('the 12 most recent current contacts remain stable while filtering', () => {
  const contacts = Array.from({length:15}, (_,i)=>person(i+1,'사람'+(i+1)))
  const index = recipientIndex({...directory, contacts})
  const shortcuts = {recentKeys:[888,...contacts.map(c=>c.key)]}
  assert.deepEqual(filterRecipients(index, '', 'recent', shortcuts)[0].visible.map(p=>p.key), contacts.slice(1,13).map(p=>p.key))
  assert.deepEqual(filterRecipients(index, '사람14', 'recent', shortcuts), [])
})
