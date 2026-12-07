import { readFileSync } from 'node:fs'
import type { WorkLinkInput } from '../../shared/types'
import { isWorkLinkOption, normalizeWorkLinkUrl, workLinkColors, workLinkIcons } from '../../shared/work-links'
import { dataPath } from './config'

function isWorkLink(value: unknown): value is WorkLinkInput {
  if (!value || typeof value !== 'object') return false
  const { id, title, url, description, icon, color } = value as Partial<WorkLinkInput>
  return typeof id === 'string' && !!id && typeof title === 'string' && !!title.trim()
    && typeof url === 'string' && normalizeWorkLinkUrl(url) === url
    && (description === undefined || typeof description === 'string')
    && (icon === undefined || isWorkLinkOption(workLinkIcons, icon))
    && (color === undefined || isWorkLinkOption(workLinkColors, color))
}

// Old installations used either a bare array or an object with links and a layout.
export function readLocalWorkLinks(): WorkLinkInput[] {
  try {
    const stored = JSON.parse(readFileSync(dataPath('work-links.json'), 'utf8'))
    const links = Array.isArray(stored) ? stored : stored?.links
    if (!Array.isArray(links) || !links.every(isWorkLink)) throw new Error()
    return links
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('이 PC에 저장된 기존 링크를 불러오지 못했습니다.')
  }
}
