import { isIPv4 } from 'node:net'

export function isSchoolLanIPv4(address) {
  if (!isIPv4(address)) return false
  const [first, second] = address.split('.').map(Number)
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
}

export function isSchoolLoopback(address) {
  return ['localhost', '::1', '[::1]'].includes(address) || (isIPv4(address) && address.startsWith('127.'))
}

export function normalizeSchoolUrl(value, schoolHostname) {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('학교 서버의 기본 주소만 입력해 주세요.')
  if (url.protocol !== 'https:' || (!isSchoolLanIPv4(url.hostname) && !isSchoolLoopback(url.hostname) && url.hostname !== schoolHostname?.toLowerCase())) {
    throw new Error('학교 서버의 HTTPS 주소를 입력해 주세요.')
  }
  return url.origin
}
