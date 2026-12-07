import type { SchoolUser } from '../../shared/school'

const compare = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })
type Person = Pick<SchoolUser,'name'|'username'|'department'>
export const departmentOf = (person: Person): string => person.department.trim() || '소속 미지정'
export function comparePeople(a: Person, b: Person): number {
  return compare.compare(departmentOf(a), departmentOf(b)) || compare.compare(a.name,b.name) || compare.compare(a.username,b.username)
}
export function matchesPerson(person: Person, words: string[]): boolean {
  const value = `${person.name} ${departmentOf(person)} ${person.username}`.toLocaleLowerCase('ko')
  return words.every(word => value.includes(word))
}
export function byDepartment<T extends Person>(people: T[]): Map<string,T[]> {
  const groups = new Map<string,T[]>()
  for (const person of people) {
    const key = departmentOf(person)
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key)!.push(person)
  }
  return groups
}
