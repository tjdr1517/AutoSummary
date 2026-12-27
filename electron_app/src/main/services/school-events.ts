import { get as getHttps } from 'node:https'
import type { ClientRequest } from 'node:http'

// The caller validates the origin before passing a session credential.
export function subscribeSchoolEvents(url: URL, token: string, ca: string | undefined, notify: (live: boolean) => void, archiveChanged: () => void, releasePublished: (version: string) => void, versionHeaders: Record<string,string>): () => void {
  let stopped = false, delay = 1000, live = false
  let retry: NodeJS.Timeout | undefined, active: ClientRequest | undefined
  function connect(): void {
    if (stopped) return
    const request = getHttps(url, { ca, rejectUnauthorized: true, agent: false, headers: { ...versionHeaders, Authorization: 'Bearer ' + token, Accept: 'text/event-stream' } })
    active = request
    function disconnected(): void {
      if (stopped || active !== request) return
      active = undefined
      request.destroy()
      if (live) { live = false; notify(false) }
      retry = setTimeout(connect, delay + Math.random() * 400)
      delay = Math.min(30_000, delay * 2)
    }
    request.setTimeout(50_000, disconnected)
    request.on('error', disconnected)
    request.once('close', disconnected)
    request.on('response', response => {
      if (response.statusCode !== 200 || !response.headers['content-type']?.startsWith('text/event-stream')) { disconnected(); return }
      let buffer = ''
      response.setEncoding('utf8')
      response.on('data', (part: string) => {
        buffer += part
        let newline: number
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trimEnd()
          buffer = buffer.slice(newline + 1)
          const release = /^data: release (\d{1,9}\.\d{1,9}\.\d{1,9})$/.exec(line)
          if (release && !stopped && active === request) releasePublished(release[1])
          if (line === 'data: mail-archives' && !stopped && active === request) archiveChanged()
          if (line === 'data: ready' || line === 'data: changed') {
            if (stopped || active !== request) return
            live = true; delay = 1000; notify(true)
            if (line === 'data: ready') archiveChanged()
          }
        }
        if (buffer.length > 4096) disconnected()
      })
      response.once('error', disconnected)
      response.once('end', disconnected)
    })
  }
  connect()
  return () => { stopped = true; clearTimeout(retry); active?.destroy() }
}
