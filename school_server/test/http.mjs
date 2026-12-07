import { request } from 'node:http'

// Test servers bind an OS-assigned port. Node fetch applies the browser port
// blocklist, which can overlap the Windows ephemeral range.
export function testRequest(url, { method, headers, body } = {}) {
  const payload = typeof body === 'string' ? Buffer.from(body) : body
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, headers: { ...(payload && { 'Content-Length': payload.length }), ...headers }
    }, async res => {
      try {
        const chunks = []
        for await (const chunk of res) chunks.push(chunk)
        resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: res.statusCode, headers: res.headers }))
      } catch (error) { reject(error) }
    })
    req.setTimeout(10_000, () => req.destroy(new Error('Local HTTP test request timed out')))
    req.on('error', reject)
    req.end(payload)
  })
}
