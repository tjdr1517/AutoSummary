// A readable draft token keeps the recipient choice with saved/restored drafts.
export const everyoneMention = /(^|\s)@모두(?=$|\s|[.,!?，。！？])/u
export function mentionsEveryone(body: string): boolean { return everyoneMention.test(body) }
export function toggleEveryoneMention(body: string): string {
  return mentionsEveryone(body)
    ? body.replace(/(^|\s)@모두(?=$|\s|[.,!?，。！？])[ \t]?/gu, '$1').replace(/^[ \t]+/, '')
    : '@모두 ' + body
}
