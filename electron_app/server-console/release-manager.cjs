const { request } = require('node:https')
const { createHash, randomUUID } = require('node:crypto')
const { createReadStream, createWriteStream } = require('node:fs')
const { open, rename, rm } = require('node:fs/promises')
const { basename } = require('node:path')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

function call(origin, path, { method = 'GET', token, payload, upload, headers, ca } = {}) {
  const bytes = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload))
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, origin), {
      method, ca, rejectUnauthorized: true,
      headers: { ...(token && { Authorization: `Bearer ${token}` }),
        ...(bytes && { 'Content-Type': 'application/json', 'Content-Length': bytes.length }), ...headers }
    }, resolve)
    req.setTimeout(60_000, () => req.destroy(new Error('배포 서버가 응답하지 않습니다.')))
    req.once('error', reject)
    if (upload) {
      upload.once('error', error => req.destroy(error))
      req.once('close', () => upload.destroy())
      upload.pipe(req)
    } else req.end(bytes)
  })
}

async function json(response) {
  const chunks = []
  let length = 0
  for await (const chunk of response) {
    length += chunk.length
    if (length > 64 * 1024) throw new Error('배포 서버 응답이 너무 큽니다.')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { return {} }
}

function createReleaseManager({ getOrigin, getCA, getArtifact, chooseFile, saveFile, getSigning }) {
  let session, selectedFile = '', working = false

  async function withAction(fn) {
    if (working) throw new Error('진행 중인 배포 작업을 기다려 주세요.')
    working = true
    try { return await fn() } finally { working = false }
  }

  function signedIn(origin) {
    if (session?.origin !== origin) session = undefined
    return session
  }

  async function requestRelease(origin, path, options) {
    const active = signedIn(origin)
    const response = await call(origin, path, { ...options, token: active?.token, ca: await getCA() })
    if (response.statusCode >= 200 && response.statusCode < 300) return response
    if ([401, 403].includes(response.statusCode) && session === active) session = undefined
    const data = await json(response)
    throw new Error(data.error || '배포 서버 요청을 완료하지 못했습니다.')
  }

  function view(data, active) {
    return {
      username: active?.username || '', current: data?.current || null, candidate: data?.candidate || null,
      chosenFile: selectedFile ? basename(selectedFile) : ''
    }
  }

  function withSession(fn) {
    return withAction(async () => {
      const origin = await getOrigin()
      const active = signedIn(origin)
      if (!active) throw new Error('배포 담당자 계정으로 로그인해 주세요.')
      return fn(origin, active)
    })
  }

  const status = async (origin, active) => view(await json(await requestRelease(origin, '/api/releases')), active)

  return {
    isWorking: () => working,
    status: () => withAction(async () => {
      const origin = await getOrigin()
      const active = signedIn(origin)
      return active ? status(origin, active) : view()
    }),
    login: ({ username, password } = {}) => withAction(async () => {
      if (typeof username !== 'string' || !username.trim() || username.trim().length > 60 ||
          typeof password !== 'string' || !password || password.length > 128) throw new Error('배포 담당자 아이디와 비밀번호를 입력해 주세요.')
      const origin = await getOrigin()
      const response = await requestRelease(origin, '/api/releases/login', { method: 'POST', payload: { username: username.trim(), password } })
      const data = await json(response)
      session = undefined
      if (typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token)) throw new Error('배포 로그인 응답을 확인할 수 없습니다.')
      const active = { origin, username: data.user?.username || username.trim(), token: data.token }
      session = active
      return status(origin, active)
    }),
    logout: () => withAction(async () => {
      const active = session
      session = undefined
      if (active) {
        try {
          if (await getOrigin() === active.origin) (await call(active.origin, '/api/logout', { method: 'POST', token: active.token, ca: await getCA() })).resume()
        } catch { /* Clear the local credential even if the server is unavailable. */ }
      }
      return view()
    }),
    choose: () => withAction(async () => {
      const path = await chooseFile()
      if (path) selectedFile = path
      return selectedFile ? basename(selectedFile) : ''
    }),
    useBuild: () => withAction(() => { selectedFile = ''; return '' }),
    upload: (notes) => withSession(async (origin, active) => {
      if (typeof notes !== 'string' || notes.length > 500) throw new Error('변경 내용은 500자까지 입력할 수 있습니다.')
      const file = selectedFile || getArtifact()
      if (!file?.toLowerCase().endsWith('.ccrelease')) throw new Error('배포 파일(.ccrelease)을 준비해 주세요.')
      const { maxReleaseHeaderBytes, maxReleaseBytes, verifyRelease, publicKey } = await getSigning()
      const handle = await open(file, 'r')
      let manifest, start
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > maxReleaseBytes + maxReleaseHeaderBytes) throw new Error('배포 파일 크기를 확인해 주세요.')
        const header = Buffer.alloc(maxReleaseHeaderBytes)
        const { bytesRead } = await handle.read(header, 0, header.length, 0)
        const end = header.subarray(0, bytesRead).indexOf(10)
        if (end < 1) throw new Error('배포 파일의 서명 정보를 읽을 수 없습니다.')
        try { manifest = verifyRelease(JSON.parse(header.subarray(0, end).toString('utf8')), publicKey) }
        catch { throw new Error('현재 배포 공개키로 확인할 수 있는 .ccrelease 파일을 선택해 주세요.') }
        start = end + 1
        if (manifest.size !== stat.size - start) throw new Error('배포 파일이 완전한지 확인해 주세요.')
      } finally { await handle.close() }
      const response = await requestRelease(origin, '/api/releases/candidate', {
        method: 'PUT', upload: createReadStream(file, { start, end: start + manifest.size - 1 }),
        headers: { 'Content-Length': manifest.size, 'X-Release-Version': manifest.version,
          'X-Release-Sha512': manifest.sha512, 'X-Release-Signature': manifest.signature,
          'X-Release-Notes': encodeURIComponent(notes) }
      })
      const result = await json(response)
      selectedFile = ''
      return view(result, active)
    }),
    publish: id => withSession(async (origin, active) =>
      view(await json(await requestRelease(origin, '/api/releases/publish', { method: 'POST', payload: { id } })), active)),
    download: id => withSession(async (origin) => {
      const { candidate } = await json(await requestRelease(origin, '/api/releases'))
      if (!candidate || candidate.id !== id) throw new Error('배포 후보가 바뀌었습니다. 새로고침해 주세요.')
      const { verifyRelease, publicKey } = await getSigning()
      if (candidate.signature) verifyRelease(candidate, publicKey)
      const target = await saveFile(`교무.zip-${candidate.version}-Setup.exe`)
      if (!target) return false
      const response = await requestRelease(origin, '/api/releases/candidate?id=' + encodeURIComponent(id))
      const pending = `${target}.${randomUUID()}.part`
      const hash = createHash('sha512')
      let length = 0
      const meter = new Transform({ transform(chunk, _, callback) {
        length += chunk.length
        if (length > candidate.size) { callback(new Error('설치 파일 크기가 등록 정보와 다릅니다.')); return }
        hash.update(chunk)
        callback(null, chunk)
      } })
      try {
        await pipeline(response, meter, createWriteStream(pending, { flags: 'wx' }))
        if (length !== candidate.size || hash.digest('base64') !== candidate.sha512) throw new Error('설치 파일 검증에 실패했습니다.')
        await rename(pending, target)
      } finally { await rm(pending, { force: true }) }
      return true
    })
  }
}

module.exports = { createReleaseManager }
