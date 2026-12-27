import type { MessengerContact, MessengerDirectory } from '../../shared/types'

export const recipientViews = { all: '전체', favorites: '즐겨찾기', recent: '최근 수신자' }
export type RecipientView = keyof typeof recipientViews

const initials = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'
const normalize = (value: string) => value.normalize('NFC').toLocaleLowerCase('ko')

// A leading consonant covers exactly 21 vowels × 28 endings. Keep other
// characters literal so mixed input such as 김ㅁㅅ and punctuation work too.
export function recipientMatcher(query: string) {
  const term = normalize(query.trim()).replace(/[ᄀ-ᄒ]/g, c => initials[c.charCodeAt(0) - 0x1100])
  if (![...term].some(c => initials.includes(c))) return (text: string) => text.includes(term)
  const pattern = [...term].map(c => {
    const index = initials.indexOf(c)
    if (index < 0) return /[.*+?^${}()|[\]\\]/.test(c) ? '\\' + c : c
    const start = 0xac00 + index * 588
    return '[' + c + String.fromCharCode(start) + '-' + String.fromCharCode(start + 587) + ']'
  }).join('')
  const regex = new RegExp(pattern, 'u')
  return (text: string) => regex.test(text)
}

export function recipientIndex(directory: MessengerDirectory, includeSelf = false) {
  const contacts = includeSelf ? directory.contacts : directory.contacts.filter(contact => contact.key !== directory.currentUserKey)
  const byKey = new Map(contacts.map(contact => [contact.key, contact]))
  const labels = new Map(contacts.map(c => [c.key, normalize([c.name, c.displayName, c.role, c.extension].join(' '))]))
  const assigned = new Set(directory.groups.flatMap(group => group.memberKeys))
  const groups = directory.groups.map(group => ({
    id: `group:${group.key}`, name: group.name,
    contacts: [...new Set(group.memberKeys)].flatMap(key => byKey.get(key) ?? [])
  })).filter(group => group.contacts.length)
  const ungrouped = contacts.filter(contact => !assigned.has(contact.key))
  if (ungrouped.length) groups.push({ id: 'ungrouped', name: groups.length ? '기타 구성원' : includeSelf ? '전체 교직원' : '전체 구성원', contacts: ungrouped })
  return { contacts, byKey, labels, groups, self: directory.currentUserKey }
}

export function filterRecipients(index: ReturnType<typeof recipientIndex>, query: string,
  view: RecipientView = 'all', shortcuts?: MessengerDirectory['shortcuts'], department?: string) {
  const matches = recipientMatcher(query)
  const term = query.trim()
  const filtered = index.groups.filter(group => !department || group.id === department).map(group => {
    const name = normalize(group.name)
    const visible = !term || matches(name) ? group.contacts : group.contacts.filter(person => {
      const label = index.labels.get(person.key)!
      return matches(term.includes(' ') ? name + ' ' + label : label)
    })
    return { ...group, visible }
  }).filter(group => group.visible.length)
  if (view === 'all') return filtered

  // Resolve against today's directory first. Never offer a removed member
  // or let a filter change the set of people already selected in the draft.
  const keys = view === 'favorites' ? shortcuts?.favoriteKeys : shortcuts?.recentKeys
  const members: MessengerContact[] = []
  for (const key of new Set(keys)) {
    const person = index.byKey.get(key)
    if (person && key !== index.self) members.push(person)
    if (view === 'recent' && members.length === 12) break
  }
  const matching = term || department ? new Set(filtered.flatMap(group => group.visible.map(person => person.key))) : undefined
  const visible = matching ? members.filter(person => matching.has(person.key)) : members
  return visible.length ? [{ id: view, name: recipientViews[view], contacts: members, visible }] : []
}

export function recipientGroups(directory: MessengerDirectory, query: string) {
  const index = recipientIndex(directory)
  return { contacts: index.contacts, groups: filterRecipients(index, query) }
}

export function toggleRecipients(current: number[], keys: number[]): number[] {
  const targets = new Set(keys)
  return keys.length > 0 && keys.every(key => current.includes(key))
    ? current.filter(key => !targets.has(key))
    : [...new Set([...current, ...keys])]
}
