import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

export function authorizeLoopback<T>(options: {
  authorize: (redirectUri: string, state: string, challenge: string) => Promise<string>
  exchange: (redirectUri: string, code: string, verifier: string) => Promise<T>
  openUrl: (url: string) => Promise<unknown>
  timeoutMs?: number
}): Promise<T> {
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return new Promise((resolve, reject) => {
    let settled = false, exchanging = false, redirectUri = ''
    const finish = (error?: unknown, value?: T): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      server.close()
      server.closeIdleConnections()
      if (error) reject(error)
      else resolve(value as T)
    }
    const server = createServer(async (request, response) => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      let url: URL
      try { url = new URL(request.url || '/', 'http://127.0.0.1') }
      catch { response.writeHead(400).end('잘못된 인증 요청입니다.'); return }
      const received = Buffer.from(url.searchParams.get('state') || '')
      if (request.method !== 'GET' || url.pathname !== '/oauth/callback' || received.length !== state.length || !timingSafeEqual(received, Buffer.from(state))) {
        response.writeHead(403).end('인증 요청이 일치하지 않습니다.')
        return
      }
      if (settled || exchanging) { response.writeHead(409).end('이미 처리 중인 인증 요청입니다.'); return }
      exchanging = true
      try {
        const code = url.searchParams.get('code')
        if (!code || url.searchParams.has('error')) throw new Error('Google 인증이 취소되었거나 인증 코드가 없습니다.')
        const result = await options.exchange(redirectUri, code, verifier)
        if (settled) return
        response.end('교무.zip 연결이 완료되었습니다. 이 창을 닫아도 됩니다.')
        finish(undefined, result)
      } catch (error) {
        response.writeHead(400).end('Google 연결을 완료하지 못했습니다. 앱에서 다시 시도해 주세요.')
        finish(error)
      }
    })
    const deadline = setTimeout(() => {
      finish(new Error('Google 인증 시간이 초과되었습니다. 다시 연결해 주세요.'))
      server.closeAllConnections()
    }, options.timeoutMs ?? 180_000)
    server.on('error', finish)
    server.listen(0, '127.0.0.1', async () => {
      try {
        redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/oauth/callback`
        const url = await options.authorize(redirectUri, state, challenge)
        if (!settled) await options.openUrl(url)
      } catch (error) { finish(error) }
    })
  })
}
