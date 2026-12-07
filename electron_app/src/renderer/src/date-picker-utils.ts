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
export function pickerDays(month:string):string[] { const first=parsePickerDate(month)!;first.setDate(1);first.setDate(first.getDate()-first.getDay());return Array.from({length:42},(_,index)=>{const date=new Date(first);date.setDate(date.getDate()+index);return pickerIso(date)}) }
