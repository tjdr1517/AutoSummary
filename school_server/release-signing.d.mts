import type { KeyObject } from 'node:crypto'

export interface ReleaseFile {
  version: string
  sha512: string
  size: number
}
export interface SignedRelease extends ReleaseFile {
  signature: string
}
export const releaseVersionPattern: RegExp
export const maxReleaseBytes: number
export const maxReleaseHeaderBytes: number
export function releaseFilename(version: string): string
export function readReleasePublicKey(pem: string | Buffer): KeyObject
export function signRelease(release: ReleaseFile, key: KeyObject): SignedRelease
export function verifyRelease(release: unknown, key: KeyObject): SignedRelease
