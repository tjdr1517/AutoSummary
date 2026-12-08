import test from 'node:test'
import assert from 'node:assert/strict'
import { recipientGroups, toggleRecipients } from '../src/renderer/src/message-recipients.ts'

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
