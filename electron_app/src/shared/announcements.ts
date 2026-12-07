export const announcementCategories = [
  { id: 'academic', label: '교무·학사' },
  { id: 'admin', label: '행정' },
  { id: 'event', label: '행사·연수' },
  { id: 'safety', label: '시설·안전' },
  { id: 'other', label: '기타' }
] as const
export function announcementCategoryLabel(id?: string): string {
  return announcementCategories.find(category => category.id === id)?.label || '기타'
}
