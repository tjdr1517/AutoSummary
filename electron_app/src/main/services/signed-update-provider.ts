import type { KeyObject } from 'node:crypto'
import electronUpdater from 'electron-updater'
import type { UpdateInfo } from 'builder-util-runtime'
import type { Provider, ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import { maxReleaseHeaderBytes, releaseFilename, verifyRelease } from '../../../../school_server/release-signing.mjs'

export const signedReleaseFeed = 'latest-signed.json'

export class SignedUpdateError extends Error {
  constructor(public readonly code: 'not-published' | 'invalid') {
    super(code === 'not-published' ? '서명된 정식 버전이 아직 없습니다.' : '업데이트 서명을 확인할 수 없습니다.')
  }
}

async function readMetadata(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new SignedUpdateError('invalid')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxReleaseHeaderBytes) throw new SignedUpdateError('invalid')
      chunks.push(value)
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw new SignedUpdateError('invalid') }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export function signedUpdateProvider(
  feed: URL, key: KeyObject, fetch: (url: string, init: RequestInit) => Promise<Response>
): new (options: unknown, updater: unknown, runtime: ProviderRuntimeOptions) => Provider<UpdateInfo> {
  return class extends electronUpdater.Provider<UpdateInfo> {
    constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
      super({ ...runtime, isUseMultipleRangeRequest: false })
    }

    async getLatestVersion(): Promise<UpdateInfo> {
      const response = await fetch(new URL(signedReleaseFeed, feed).href, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        if (response.status === 404) throw new SignedUpdateError('not-published')
        throw new Error('학교 서버에서 업데이트 정보를 받을 수 없습니다.')
      }
      const metadata = await readMetadata(response)
      try {
        const { version, size, sha512 } = verifyRelease(metadata, key)
        const name = releaseFilename(version)
        return { version, releaseDate: '', path: name, sha512, files: [{ url: name, size, sha512 }] }
      } catch { throw new SignedUpdateError('invalid') }
    }

    resolveFiles(info: UpdateInfo) {
      return info.files.map(file => ({ url: new URL(file.url, feed), info: file }))
    }
  }
}
