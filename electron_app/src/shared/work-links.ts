export const workLinkIcons = {
  link: '링크', home: '홈', file: '문서', tasks: '업무', calendar: '일정',
  mail: '메일', people: '연락처', announcement: '공지', star: '별', clock: '시간'
} as const
export const workLinkColors = {
  purple: '보라', blue: '파랑', teal: '청록', green: '초록', amber: '주황', rose: '분홍', slate: '회색'
} as const
export const workLinkLayouts = { cards: '기본 카드', compact: '작은 카드', wide: '큰 카드', list: '목록' } as const

export type WorkLinkIcon = keyof typeof workLinkIcons
export type WorkLinkColor = keyof typeof workLinkColors
export type WorkLinksLayout = keyof typeof workLinkLayouts

export function isWorkLinkOption<Options extends object>(options: Options, value: unknown): value is keyof Options {
  return typeof value === 'string' && Object.hasOwn(options, value)
}

export function normalizeWorkLinkUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const address = value.trim()
  if (address.length > 4096 || !/^https?:\/\/[^/\\]/i.test(address)) return
  const url = URL.parse(address)
  if (url && !url.username && !url.password && url.href.length <= 4096) return url.href
}
