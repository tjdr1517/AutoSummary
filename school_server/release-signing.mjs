import { createPublicKey, sign, verify } from 'node:crypto'

export const releaseVersionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
export const maxReleaseBytes = 512 * 1024 * 1024
export const maxReleaseHeaderBytes = 4096
export const releaseFilename = version => `CoolCalendar-${version}-Setup.exe`

export function readReleasePublicKey(pem) {
  const text = pem.toString().trim()
  if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=]+\r?\n-----END PUBLIC KEY-----$/.test(text)) {
    throw new Error('배포 공개키 파일에는 공개키 PEM만 넣어 주세요.')
  }
  const key = createPublicKey(text)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('교무.zip 배포 공개키 형식을 확인해 주세요.')
  return key
}

function isBase64(value, bytes) {
  if (typeof value !== 'string' || value.length !== Math.ceil(bytes / 3) * 4) return false
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === bytes && decoded.toString('base64') === value
}

function releasePayload({ version, sha512, size }) {
  if (typeof version !== 'string' || !releaseVersionPattern.test(version) || !isBase64(sha512, 64)
    || !Number.isSafeInteger(size) || size < 3 || size > maxReleaseBytes) {
    throw new Error('배포 버전, 파일 크기 또는 SHA-512 값을 확인해 주세요.')
  }
  return Buffer.from(JSON.stringify(['coolcalendar-windows-nsis-v1', version, sha512, size]))
}

export function signRelease(release, key) {
  if (key.asymmetricKeyType !== 'ed25519' || key.type !== 'private') throw new Error('교무.zip 배포 개인키 형식을 확인해 주세요.')
  const { version, sha512, size } = release
  return { version, sha512, size, signature: sign(null, releasePayload(release), key).toString('base64') }
}

export function verifyRelease(release, key) {
  if (!release || typeof release !== 'object') throw new Error('업데이트 서명 정보가 없습니다.')
  const { version, sha512, size, signature } = release
  if (!isBase64(signature, 64) || key.asymmetricKeyType !== 'ed25519' ||
    !verify(null, releasePayload({ version, sha512, size }), key, Buffer.from(signature, 'base64'))) {
    throw new Error('교무.zip 배포 키로 서명된 업데이트인지 확인할 수 없습니다.')
  }
  return { version, sha512, size, signature }
}
