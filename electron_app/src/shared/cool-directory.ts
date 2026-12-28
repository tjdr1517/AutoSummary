import type { MessengerGroup } from './types'

export interface CoolPerson { key: number; name: string; displayName: string }
export interface CoolImport { source: string; groups: MessengerGroup[]; contacts: CoolPerson[] }
export interface CoolRow extends CoolPerson {
  userId: string | null
  missing: boolean
  excluded: boolean
  account?: { username: string; password: string }
  departmentKey?: number
  keepDepartment?: boolean
  review?: boolean
}
export interface RosterUser {
  id: string; username: string; name: string; department: string; active: boolean
  secondary?: string[]
  importedSecondary?: string[]
}
export interface CoolRoster extends CoolImport {
  supportsSecondaryImport?: boolean
  supportsDepartmentImport?: boolean
  schoolGroupNames?: string[]
  departmentGroups?: number[]
  groups: (MessengerGroup & { published?: boolean })[]
  revision: number
  updatedAt: string
  usersVersion: string
  users: RosterUser[]
  contacts: CoolRow[]
}
