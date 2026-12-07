import { createSocket } from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { get } from 'node:https'
import { networkInterfaces } from 'node:os'
import { isSchoolLanIPv4, isSchoolLoopback, normalizeSchoolUrl } from './school-address.mjs'

const group = '239.255.74.54'
const discoveryPort = 17455
const requestPrefix = 'CoolCalendar/find/1 '
const replyPrefix = 'CoolCalendar/server/1 '

export async function startSchoolDiscovery({ host, port, origin, allowlist, udpPort = discoveryPort }) {
  const localOnly = isSchoolLoopback(host)
  if (!localOnly && (!isSchoolLanIPv4(host) || !allowlist)) throw new Error('학교망 검색 주소를 확인해 주세요.')
  const url = origin || normalizeSchoolUrl(`https://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`)
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  socket.on('message', (packet, remote) => {
    if (packet.length !== requestPrefix.length + 32) return
    if (localOnly ? !isSchoolLoopback(remote.address) : !isSchoolLanIPv4(remote.address)) return
    if (allowlist && !allowlist.check(remote.address)) return
    const request = packet.toString('utf8')
    const id = request.slice(requestPrefix.length)
    if (request.startsWith(requestPrefix) && /^[0-9a-f]{32}$/.test(id)) {
      socket.send(replyPrefix + id + ' ' + url, remote.port, remote.address, () => {})
    }
  })
  try {
    await new Promise((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(udpPort, localOnly ? '127.0.0.1' : '0.0.0.0', () => {
        socket.off('error', reject)
        resolve()
      })
    })
    if (!localOnly) socket.addMembership(group, host)
    socket.on('error', error => console.warn('학교 서버 검색 통신 오류', error.message))
    return socket
  } catch (error) {
    socket.close()
    throw error
  }
}

function findOnInterface(address, udpPort, onReply, schoolHostname) {
  const socket = createSocket('udp4')
  const local = isSchoolLoopback(address)
  const id = randomBytes(16).toString('hex')
  const prefix = replyPrefix + id + ' '
  return new Promise(resolve => {
    let done = false, retry
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(retry)
      clearTimeout(deadline)
      socket.close()
      resolve()
    }
    const deadline = setTimeout(finish, 1000)
    socket.on('error', finish)
    socket.on('message', (packet, remote) => {
      if (remote.port !== udpPort || packet.length > 192) return
      const reply = packet.toString('utf8')
      if (!reply.startsWith(prefix)) return
      try {
        const url = normalizeSchoolUrl(reply.slice(prefix.length), schoolHostname)
        const host = new URL(url).hostname
        if (local ? isSchoolLoopback(host) && isSchoolLoopback(remote.address) : isSchoolLanIPv4(remote.address) && (host === remote.address || host === schoolHostname)) onReply(url)
      } catch { /* Ignore unrelated or invalid replies. */ }
    })
    socket.bind(0, address, () => {
      if (done) return
      try {
        if (!local) {
          socket.setMulticastInterface(address)
          socket.setMulticastTTL(1)
        }
        const send = () => socket.send(requestPrefix + id, udpPort, local ? '127.0.0.1' : group, error => { if (error) finish() })
        send()
        retry = setTimeout(send, 350)
      } catch { finish() }
    })
  })
}

function checkSchoolServer(url, ca) {
  return new Promise(resolve => {
    const request = get(new URL('/health', url), { ca, rejectUnauthorized: true, signal: AbortSignal.timeout(1800), agent: false }, response => {
      if (response.statusCode !== 200) { request.destroy(); resolve(null); return }
      const chunks = []
      let bytes = 0
      response.on('error', () => resolve(null))
      response.on('data', chunk => {
        bytes += chunk.length
        if (bytes > 4096) { request.destroy(); resolve(null); return }
        chunks.push(chunk)
      })
      response.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          resolve(data.service === 'coolcalendar-school' && data.version === 1
            ? { url, name: typeof data.name === 'string' ? data.name.trim().slice(0, 60) : '' } : null)
        } catch { resolve(null) }
      })
    })
    request.on('error', () => resolve(null))
  })
}

export async function discoverSchoolServers(knownUrls = [], {
  ca, schoolHostname, udpPort = discoveryPort, addresses = ['127.0.0.1', ...Object.values(networkInterfaces()).flat()
    .filter(row => row?.family === 'IPv4' && !row.internal && isSchoolLanIPv4(row.address)).map(row => row.address)]
} = {}) {
  const checks = new Map()
  function verify(url) {
    if (!checks.has(url) && checks.size < 24) checks.set(url, checkSchoolServer(url, ca))
  }
  for (const value of knownUrls.filter(Boolean)) {
    try { verify(normalizeSchoolUrl(value, schoolHostname)) } catch { /* Ignore obsolete saved addresses. */ }
  }
  await Promise.all([...new Set(addresses)].map(address => findOnInterface(address, udpPort, verify, schoolHostname)))
  return (await Promise.all(checks.values())).filter(Boolean).sort((a, b) => a.url.localeCompare(b.url, 'en', { numeric: true }))
}
