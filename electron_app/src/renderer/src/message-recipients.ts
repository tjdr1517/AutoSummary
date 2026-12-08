import type { MessengerContact, MessengerDirectory } from '../../shared/types'

export function recipientGroups(directory: MessengerDirectory, query: string) {
  const contacts = directory.contacts.filter(contact => contact.key !== directory.currentUserKey)
  const byKey = new Map(contacts.map(contact => [contact.key, contact]))
  const normalized = query.trim().toLocaleLowerCase('ko')
  const matches = (contact: MessengerContact) => `${contact.name} ${contact.displayName} ${contact.role} ${contact.extension}`.toLocaleLowerCase('ko').includes(normalized)
  const assigned = new Set(directory.groups.flatMap(group => group.memberKeys))
  const groups = directory.groups.map(group => ({
    id: `group:${group.key}`, name: group.name,
    contacts: [...new Set(group.memberKeys)].flatMap(key => byKey.get(key) ?? [])
  }))
  const ungrouped = contacts.filter(contact => !assigned.has(contact.key))
  if (ungrouped.length) groups.push({ id: 'ungrouped', name: directory.groups.length ? '기타 구성원' : '전체 구성원', contacts: ungrouped })
  return {
    contacts,
    groups: groups.map(group => ({ ...group, visible: group.contacts.filter(contact => !normalized || group.name.toLocaleLowerCase('ko').includes(normalized) || matches(contact)) }))
      .filter(group => group.visible.length > 0)
  }
}

export function toggleRecipients(current: number[], keys: number[]): number[] {
  const targets = new Set(keys)
  return keys.length > 0 && keys.every(key => current.includes(key))
    ? current.filter(key => !targets.has(key))
    : [...new Set([...current, ...keys])]
}
