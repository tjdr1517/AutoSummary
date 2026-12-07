// CoolMessenger accepts reservations from five minutes to three calendar months away.
export function scheduleWindow(now = new Date()): { earliest: number; latest: number } {
  const last = new Date(now)
  last.setDate(1)
  last.setMonth(last.getMonth() + 4, 0)
  last.setDate(Math.min(now.getDate(), last.getDate()))
  return { earliest: now.getTime() + 5 * 60_000, latest: last.getTime() }
}

export function scheduleDelay(value: unknown, now = new Date()): number {
  if (value === undefined) return 0
  const target = typeof value === 'string' ? Date.parse(value) : NaN
  const { earliest, latest } = scheduleWindow(now)
  if (!Number.isFinite(target) || target < earliest || target > latest) {
    throw new Error('예약 시간은 지금부터 5분 이후, 3개월 이내로 선택해 주세요.')
  }
  return Math.floor(target / 1000) - Math.floor(now.getTime() / 1000)
}

export function localScheduleMinute(timestamp: number): string {
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
