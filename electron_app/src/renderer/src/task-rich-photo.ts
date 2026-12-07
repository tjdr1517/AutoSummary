import type { RichNode } from '../../shared/school'
import { noticeImageIds } from './NoticeRichEditor'

export async function pickTaskPhoto(document: RichNode | null) {
  if (noticeImageIds(document).length >= 5) throw new Error('본문 사진은 최대 5개까지 넣을 수 있습니다.')
  const files = await window.coolcalendar.chooseMessageAssets('image')
  try {
    if (!files.length) return null
    if (files.length > 1) throw new Error('본문 사진은 한 장씩 선택해 주세요.')
    const file = files[0], dataUrl = file.dataUrl || ''
    if (dataUrl.length > Math.ceil(2 * 1024 * 1024 / 3) * 4 + 22) throw new Error('본문 사진은 변환 후 장당 2MB 이내로 선택해 주세요.')
    if (JSON.stringify(document).length + dataUrl.length > 8 * 1024 * 1024) throw new Error('본문 사진은 합계 6MB 이내로 넣어 주세요.')
    return { file: { id: file.id, name: file.name, size: file.size, createdAt: new Date().toISOString() }, dataUrl }
  } finally { if (files.length) await window.coolcalendar.discardMessageAssets(files.map(file => file.id)) }
}
