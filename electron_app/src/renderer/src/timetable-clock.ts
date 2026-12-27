export const schoolDays = ['월', '화', '수', '목', '금']

export const periods = [
  ['08:40', '09:30'], ['09:40', '10:30'], ['10:40', '11:30'], ['11:40', '12:30'],
  ['13:20', '14:10'], ['14:20', '15:10'], ['15:20', '16:10']
] as const

const seoulClock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})

export function timetableStatus(now: number, slots: string[] = []) {
  const parts = seoulClock.formatToParts(now)
  const part = (type: 'weekday' | 'hour' | 'minute') => parts.find(p => p.type === type)!.value
  const today = part('weekday'), day = schoolDays.indexOf(today)
  const idle = (label: string, detail = '') => ({ today, label, detail, currentSlot: null })
  if (day < 0) return idle('주말')

  const time = part('hour') + ':' + part('minute')
  for (const [i, [start, end]] of periods.entries()) {
    if (time < start) {
      const label = i === 0 ? '수업 시작 전' : i === 4 ? '점심시간' : '쉬는 시간'
      return idle(label, (i + 1) + '교시 ' + start + ' 시작')
    }
    if (time < end) {
      const currentSlot = day * periods.length + i
      const lesson = slots[currentSlot]?.trim().split(/\r?\n/).filter(Boolean).join(' · ') || '공강'
      return { today, currentSlot, label: '지금 ' + (i + 1) + '교시', detail: lesson + ' · ' + start + '~' + end }
    }
  }
  return idle('오늘 수업 종료')
}

export function schoolDate(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
}
export function shiftDate(date: string, days: number): string {
  return new Date(new Date(date + 'T00:00:00Z').getTime() + days * 86400000).toISOString().slice(0, 10)
}

export function schoolWeekDates(date: string) {
  const day = (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7
  return schoolDays.map((_, index) => shiftDate(date, index - day))
}

export function schoolWeekLabel(dates: string[]) {
  const [year, month, first] = dates[0].split('-').map(Number)
  const [endYear, endMonth, last] = dates[4].split('-').map(Number)
  const suffix = endYear !== year ? endYear + '년 ' + endMonth + '월 ' : endMonth !== month ? endMonth + '월 ' : ''
  return `${year}년 ${month}월 ${first}일 – ${suffix}${last}일`
}
