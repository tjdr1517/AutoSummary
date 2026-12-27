export function parsePickerDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  if (year < 1 || year > 9999) return null
  const date = new Date(0); date.setHours(12, 0, 0, 0); date.setFullYear(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null
}
export function pickerIso(date: Date): string { return `${String(date.getFullYear()).padStart(4,'0')}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}` }
export function pickerAddDays(value:string, days:number):string { const date=parsePickerDate(value)!;date.setDate(date.getDate()+days);return pickerIso(date) }
export function pickerMonth(value:string, offset:number):string { const date=parsePickerDate(value)!;date.setDate(1);date.setMonth(date.getMonth()+offset);return pickerIso(date) }
export function pickerAllowed(value:string,min?:string,max?:string):boolean { return Boolean(parsePickerDate(value)) && (!min||value>=min) && (!max||value<=max) }
function calendarRange(anchor: string, count: number, mondayFirst: boolean): string[] {
  const first = parsePickerDate(anchor)!
  first.setDate(first.getDate() - (first.getDay() + (mondayFirst ? 6 : 0)) % 7)
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(first)
    date.setDate(date.getDate() + index)
    return pickerIso(date)
  })
}
export function pickerDays(month: string, mondayFirst = false): string[] {
  return calendarRange(pickerMonth(month, 0), 42, mondayFirst)
}
export function pickerWeek(date: string, mondayFirst = false): string[] {
  return calendarRange(date, 7, mondayFirst)
}

export function normalizePickerDate(input:string, year:string):string {
  const text=input.trim()
  if (/^[0-9]{8}$/.test(text)) return text.slice(0,4)+'-'+text.slice(4,6)+'-'+text.slice(6)
  if (/^[0-9]{4}$/.test(text)) return year+'-'+text.slice(0,2)+'-'+text.slice(2)
  const match=text.match(/^(?:([0-9]{4})[./-])?([0-9]{1,2})[./-]([0-9]{1,2})$/)
  return match ? [match[1] || year,match[2].padStart(2,'0'),match[3].padStart(2,'0')].join('-') : text
}

export function normalizePickerTime(input:string):string {
  const text=input.trim()
  if (/^[0-9]{1,2}$/.test(text)) return text.padStart(2,'0')+':00'
  if (/^[0-9]{3,4}$/.test(text)) return text.slice(0,-2).padStart(2,'0')+':'+text.slice(-2)
  return text.replace(/^([0-9]):/,'0$1:')
}
