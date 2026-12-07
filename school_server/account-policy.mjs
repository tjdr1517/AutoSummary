export const schoolUsernamePattern = String.raw`[A-Za-z0-9._\-\p{Script=Hangul}]+`
export const schoolUsernameLabel = '한글·영문·숫자·점·밑줄·하이픈'
export const schoolUsernameMaxLength = 60
export const schoolPasswordMinLength = 8
export const schoolPasswordMaxLength = 128

const allowedCharacters = new RegExp(`^${schoolUsernamePattern}$`, 'u')
export function normalizeSchoolUsername(value) {
  return value.trim().normalize('NFC').toLowerCase()
}

export function schoolUsernameError(value) {
  const username = normalizeSchoolUsername(value)
  if (!allowedCharacters.test(username)) return `아이디에 사용할 수 있는 문자는 ${schoolUsernameLabel}입니다.`
  if (/^모두(?:\.|$)/u.test(username)) return '전체 알림 표기와 겹치는 아이디입니다. 다른 아이디를 입력해 주세요.'
  return ''
}
