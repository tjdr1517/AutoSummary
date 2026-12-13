export function validMessageFilename(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 &&
    name === name.trim() && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !name.endsWith('.') &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}

// The server and Windows clients need distinct names even when the originals
// come from different folders. Reserve explicit names before numbering copies.
export function uniqueMessageFilenames(names: string[]): string[] {
  const key = (name: string) => name.normalize('NFC').toLowerCase()
  const reserved = new Set(names.map(key))
  const next = new Map<string, number>()
  return names.map(name => {
    const id = key(name)
    let n = next.get(id)
    if (!n) { next.set(id, 2); return name }
    const dot = name.lastIndexOf('.')
    const suffix = dot > 0 && name.length - dot <= 240 ? name.slice(dot) : ''
    const stem = name.slice(0, name.length - suffix.length)
    for (;;) {
      const ending = ' (' + n++ + ')' + suffix
      const candidate = stem.slice(0, 255 - ending.length).replace(/[\uD800-\uDBFF]$/, '') + ending
      if (reserved.has(key(candidate))) continue
      reserved.add(key(candidate))
      next.set(id, n)
      return candidate
    }
  })
}
