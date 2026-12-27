// Keep untrusted markup in a detached document. Display and forwarding must
// read the same text, including messages first saved by the official client.
export function messageBodyDocument(html: string, plainText?: string): Document {
  const source = document.implementation.createHTMLDocument('')
  source.documentElement.innerHTML = html
  if (!plainText?.includes("'") || !html.includes("''")) return source

  // Gentoo can store two apostrophes in HTML for each one in its plain text.
  // Require the whole text to agree before changing anything. This preserves
  // intentional consecutive quotes and never rewrites markup or attributes.
  const compact = (value: string) => value.replace(/\s+/g, '')
  const visible = source.body.textContent ?? ''
  if (!visible.includes("''") || compact(visible.replaceAll("''", "'")) !== compact(plainText)) return source
  const walker = source.createTreeWalker(source.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue?.includes("''")) node.nodeValue = node.nodeValue.replaceAll("''", "'")
  }
  return source
}
