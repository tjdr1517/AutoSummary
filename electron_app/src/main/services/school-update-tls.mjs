import { connect as tlsConnect } from 'node:tls'
import { isIP } from 'node:net'
import { X509Certificate } from 'node:crypto'

export function verifySchoolUpdatePeer(feed, ca, request, callback) {
  const host = feed.hostname.replace(/^\[|\]$/g, '')
  if (request.hostname !== host || feed.protocol !== 'https:') { callback(-2); return }
  // Chromium's updater session has no custom CA option. Validate the same
  // leaf with Node's full chain, hostname and validity checks.
  const socket = tlsConnect({ host, port: Number(feed.port || 443), ca, rejectUnauthorized: true, servername: isIP(host) ? undefined : host })
  let done = false
  const finish = code => { if (!done) { done = true; socket.destroy(); callback(code) } }
  socket.once('secureConnect', () => {
    try { finish(socket.getPeerCertificate().raw.equals(new X509Certificate(request.certificate.data).raw) ? 0 : -2) }
    catch { finish(-2) }
  })
  socket.setTimeout(4000, () => finish(-2))
  socket.once('error', () => finish(-2))
  socket.once('close', () => finish(-2))
}
