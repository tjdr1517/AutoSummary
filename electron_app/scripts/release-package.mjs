import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { maxReleaseBytes, readReleasePublicKey, releaseVersionPattern, signRelease } from '../../school_server/release-signing.mjs'
import { schoolOrigin, schoolAuthority } from '../../school_server/school-tls.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
const privatePath = process.env.COOLCALENDAR_RELEASE_PRIVATE_KEY || join(localAppData, 'CoolCalendar', 'ReleaseSigning', 'private.pem')
const publicPath = fileURLToPath(new URL('../../school_server/release-signing-public.pem', import.meta.url))

export async function writeSchoolDeployment(configPath, output) {
  let profile
  if (configPath) {
    const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
    const { resolveSchoolHost } = await import('../../school_server/server.mjs')
    const host = resolveSchoolHost(config)
    const pem = process.env.COOLCALENDAR_SCHOOL_CA ? readFileSync(process.env.COOLCALENDAR_SCHOOL_CA, 'utf8') : schoolAuthority(configPath, config)
    if (!pem && !config.tls?.certFile) throw new Error('학교 서버를 한 번 시작해서 학교 인증서를 준비하세요. 다른 PC에서 빌드하면 해당 학교의 ca.pem을 COOLCALENDAR_SCHOOL_CA로 지정하세요.')
    const authority = pem ? new X509Certificate(pem) : undefined
    if (authority && !authority.ca) throw new Error('학교 인증기관의 공개 인증서(ca.pem)를 확인하세요.')
    profile = { serverUrl: schoolOrigin(config, host), certificateAuthority: authority?.toString() }
  } else {
    throw new Error('교직원 설치본에 포함할 학교 서버 설정을 먼저 저장해 주세요.')
  }
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'school-deployment.json'), JSON.stringify(profile))
}

function protectKeyPath(path, directory = false) {
  if (process.platform !== 'win32') {
    chmodSync(path, directory ? 0o700 : 0o600)
    return
  }
  const options = { windowsHide: true, encoding: 'utf8' }
  const info = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], options)
  const sid = info.match(/\bS-1-(?:\d+-)*\d+\b/)?.[0]
  if (!sid) throw new Error('Windows 계정 정보를 확인해 배포 개인키 권한을 설정할 수 없습니다.')
  const permissions = directory ? '(OI)(CI)F' : 'F'
  execFileSync('icacls.exe', [path, '/inheritance:r', '/grant:r', `*${sid}:${permissions}`, `*S-1-5-18:${permissions}`], options)
}

function loadPrivateKey(allowCreation) {
  const managedPath = !process.env.COOLCALENDAR_RELEASE_PRIVATE_KEY
  if (!existsSync(privatePath)) {
    if (!allowCreation || !managedPath || existsSync(publicPath)) {
      throw new Error(`기존 배포 개인키를 ${privatePath}에 복원하거나 COOLCALENDAR_RELEASE_PRIVATE_KEY로 경로를 지정하세요.`)
    }
    mkdirSync(dirname(privatePath), { recursive: true, mode: 0o700 })
    protectKeyPath(dirname(privatePath), true)
    const { privateKey } = generateKeyPairSync('ed25519')
    writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
    console.log(`배포 개인키를 만들었습니다. 안전한 곳에 백업하세요. ${privatePath}`)
  }
  if (allowCreation && managedPath) protectKeyPath(privatePath)
  const privateKey = createPrivateKey(readFileSync(privatePath))
  const publicPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' })
  const publicKey = readReleasePublicKey(publicPem)
  if (!existsSync(publicPath) && allowCreation) writeFileSync(publicPath, publicPem, { flag: 'wx' })
  if (!readReleasePublicKey(readFileSync(publicPath)).equals(publicKey)) {
    throw new Error('기존 배포 공개키와 개인키가 일치하지 않습니다. 기존 배포 키를 사용하세요.')
  }
  return privateKey
}

export async function packInstaller(installer, destination, version, privateKey) {
  const source = await open(installer, 'r')
  const temp = `${destination}.${randomUUID()}.tmp`
  try {
    const { size } = await source.stat()
    const magic = Buffer.alloc(2)
    await source.read(magic, 0, magic.length, 0)
    if (size < 3 || size > maxReleaseBytes || magic.toString() !== 'MZ') throw new Error('교무.zip Windows 설치 파일을 확인해 주세요.')
    const digest = createHash('sha512')
    for await (const chunk of source.createReadStream({ autoClose: false, start: 0 })) digest.update(chunk)
    const header = signRelease({ version, size, sha512: digest.digest('base64') }, privateKey)
    await pipeline(async function* () {
      yield Buffer.from(JSON.stringify(header) + '\n')
      yield* source.createReadStream({ autoClose: false, start: 0 })
    }, createWriteStream(temp, { flags: 'wx' }))
    await rename(temp, destination)
  } finally {
    await source.close()
    await rm(temp, { force: true })
  }
}

async function main() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  if (!releaseVersionPattern.test(version)) throw new Error('package.json에 정식 버전 번호를 지정하세요.')
  const action = process.argv[2]
  if (!['prepare', 'pack'].includes(action)) throw new Error('배포 키 준비 또는 배포 파일 생성을 선택하세요.')
  const key = loadPrivateKey(action === 'prepare')
  if (action === 'prepare') {
    const defaultConfig = resolve(root, '../school_server/server.json')
    const schoolConfig = process.env.COOLCALENDAR_SCHOOL_CONFIG || (existsSync(defaultConfig) ? defaultConfig : '')
    await writeSchoolDeployment(schoolConfig, join(root, 'build', 'generated-school'))
  }
  if (action === 'pack') {
    const output = join(root, 'release', 'current', version)
    const destination = join(output, `교무.zip-${version}.ccrelease`)
    await packInstaller(join(output, `교무.zip-${version}-Setup.exe`), destination, version, key)
    console.log(`배포 관리 화면에 올릴 파일 ${destination}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main() }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
