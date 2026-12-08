export function validMessageFilename(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 &&
    name === name.trim() && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !name.endsWith('.') &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}
