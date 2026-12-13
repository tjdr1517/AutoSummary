export const notificationColors = { system: '#f8fafc', blueprint: '#dceafa', chalk: '#24463d', letter: '#fff0df' } as const
export const notificationTones = { system: 'Windows 기본음', message: '메신저', mail: '메일' } as const
export const notificationExamples = { memo: '쪽지', task: '업무', chat: '대화', announcement: '공지' } as const
export const notificationFonts = { coolcalendar: '교무.zip 기본 글꼴', malgun: '맑은 고딕', batang: '바탕' } as const
export type NotificationExample = keyof typeof notificationExamples
export interface NotificationStyle {
  notificationMode: 'custom' | 'windows'
  notificationBackground: string
  notificationTransparency: number
  notificationFont: keyof typeof notificationFonts
  notificationWidth: number
  notificationPositionX: number
  notificationPositionY: number
  notificationSeconds: number
  notificationTone: keyof typeof notificationTones
  notificationSound: boolean
  notificationPreview: boolean
}

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback
}

export function normalizeNotificationStyle(input: Partial<NotificationStyle> & { notificationTheme?: unknown } = {}): NotificationStyle {
  const { notificationTheme, notificationTone, notificationBackground } = input
  const legacyColor = typeof notificationTheme === 'string' && Object.hasOwn(notificationColors, notificationTheme)
    ? notificationColors[notificationTheme as keyof typeof notificationColors] : notificationColors.system
  return {
    notificationMode: input.notificationMode === 'windows' ? 'windows' : 'custom',
    notificationBackground: typeof notificationBackground === 'string' && /^#[0-9a-f]{6}$/i.test(notificationBackground) ? notificationBackground.toLowerCase() : legacyColor,
    notificationTransparency: bounded(input.notificationTransparency, 0, 0, 100),
    notificationFont: typeof input.notificationFont === 'string' && Object.hasOwn(notificationFonts, input.notificationFont) ? input.notificationFont : 'coolcalendar',
    notificationWidth: bounded(input.notificationWidth, 360, 280, 480),
    notificationPositionX: bounded(input.notificationPositionX, 100, 0, 100),
    notificationPositionY: bounded(input.notificationPositionY, 100, 0, 100),
    notificationSeconds: bounded(input.notificationSeconds, 6, 2, 30),
    notificationTone: typeof notificationTone === 'string' && Object.hasOwn(notificationTones, notificationTone) ? notificationTone : 'system',
    notificationSound: input.notificationSound !== false,
    notificationPreview: input.notificationPreview === true
  }
}

export function notificationHeight(width: number): number { return Math.round(width * 0.26 + 18) }

export function notificationInk(background: string): string {
  const linear = [1, 3, 5].map(i => {
    const value = parseInt(background.slice(i, i + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722 > 0.179 ? '#000000' : '#ffffff'
}

export interface PopupContent { title: string; body: string; kind: NotificationExample; style: NotificationStyle }

export function sampleNotification(kind: NotificationExample, preview: boolean): { title: string; body: string } {
  switch (kind) {
    case 'memo': return preview ? { title: '교무.zip 새 쪽지 · 김선생', body: '회의 자료를 보내드립니다.' } : { title: '교무.zip 새 쪽지', body: '새 쪽지가 도착했습니다.' }
    case 'task': return preview ? { title: '새 업무 배정 · 학년 협의회 준비', body: '새 업무가 등록되었습니다.' } : { title: '새 업무 배정', body: '클릭하여 확인하세요.' }
    case 'chat': return preview ? { title: '새 대화 · 교무부', body: '김선생 · 회의는 오후 3시에 시작합니다.' } : { title: '새 대화', body: '클릭하여 확인하세요.' }
    case 'announcement': return preview ? { title: '새 학교 공지', body: '다음 주 교직원 회의 안내' } : { title: '새 학교 공지', body: '클릭하여 확인하세요.' }
  }
}
