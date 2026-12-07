import type { TimetableDay, TimetableChange } from '../../shared/school'

type Row = TimetableDay['rows'][number]
export function candidateProblem({ row, period, kind, sourceNumber, sourcePeriod, date, targetDate, day, targetDay }: {
  row: Row; period: number; kind: TimetableChange['kind']; sourceNumber: number; sourcePeriod: number
  date: string; targetDate: string; day: TimetableDay; targetDay: TimetableDay | null
}): string {
  if (!row.userId) return '계정 미연결'
  if (row.number === sourceNumber) return '선택한 교사'
  if (row.annotations[period - 1]) return '이미 변경된 수업'
  if (kind === 'cover') return period !== sourcePeriod ? '결강 수업과 같은 교시만 배정할 수 있습니다' : row.slots[period - 1].trim() ? '수업 있음' : ''
  if (!row.slots[period - 1].trim()) return '공강'
  if (!targetDay) return '시간표 확인 중'
  if (date === targetDate && sourcePeriod === period) return ''
  const destination = targetDay.rows.find(item => item.number === sourceNumber)
  const other = day.rows.find(item => item.number === row.number)
  if (!destination || !other) return '시간표 없음'
  if (destination.slots[period - 1].trim() || destination.annotations[period - 1]) return '원래 교사가 받을 시간에 수업이 있습니다'
  if (other.slots[sourcePeriod - 1].trim() || other.annotations[sourcePeriod - 1]) return '상대 교사가 받을 시간에 수업이 있습니다'
  return ''
}
