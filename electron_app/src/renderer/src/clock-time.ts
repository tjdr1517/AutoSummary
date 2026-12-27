const nativeHours = ['열두', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한']
const numbers = '영일이삼사오육칠팔구'

export function koreanTime(hour: number, minute: number) {
  const tens = Math.floor(minute / 10)
  const minutes = (tens > 1 ? numbers[tens] : '') + (tens ? '십' : '') + (minute % 10 ? numbers[minute % 10] : '')
  return { hour: nativeHours[hour % 12] + ' 시', minute: minutes ? minutes + ' 분' : '정각' }
}

// Reuse the Intl instances for every tick, including across changes in daylight saving time.
export function clockReader(timeZone: string) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  const date = new Intl.DateTimeFormat('ko-KR', { timeZone, month: 'long', day: 'numeric', weekday: 'long' })
  return (now: number) => {
    const [hour, minute, second] = time.format(now).split(':')
    return { hour, minute, second, period: Number(hour) < 12 ? '오전' : '오후', date: date.format(now) }
  }
}
