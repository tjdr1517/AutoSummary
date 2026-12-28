import type { SchoolSnapshot } from '../../shared/school'

// Stable school IDs let a person belong to multiple units without duplicate invitations.
export function schoolUnits(users:SchoolSnapshot['users'], organization:SchoolSnapshot['organization']) {
  const available=new Set(users.map(u=>u.id))
  const units=new Map<string, Set<string>>()
  function add(name:string,id:string) {
    if(!name || !available.has(id))return
    if(!units.has(name))units.set(name,new Set())
    units.get(name)!.add(id)
  }
  for(const user of users)add(user.department,user.id)
  for(const group of organization?.groups ?? [])for(const id of group.userIds)add(group.name,id)
  return units
}
