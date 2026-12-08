export function searchTermPattern(term: string): RegExp {
  const words = term.trim().split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp('(' + words.join('\\s+') + ')', 'giu')
}

// CSS ranges keep the original markup, clipboard text and print copy intact.
export function highlightMailBody(root: HTMLElement, term: string): () => void {
  const highlight = new Highlight()
  const pattern = searchTermPattern(term)
  const boundaries = 'div,p,br,hr,img,pre,blockquote,h1,h2,h3,h4,h5,h6,li,td,th,caption'
  let nodes: Text[] = []
  function flush() {
    if (!nodes.length) return
    const text = nodes.map(node => node.data).join('')
    let index = 0, offset = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      while (offset + nodes[index].length <= start) offset += nodes[index++].length
      const range = new Range()
      range.setStart(nodes[index], start - offset)
      while (offset + nodes[index].length < end) offset += nodes[index++].length
      range.setEnd(nodes[index], end - offset)
      highlight.add(range)
    }
    nodes = []
  }
  function visit(node: Node) {
    if (node instanceof Text) {
      if (node.length) nodes.push(node)
      return
    }
    const boundary = node instanceof Element && node.matches(boundaries)
    if (boundary) flush()
    node.childNodes.forEach(visit)
    if (boundary) flush()
  }
  visit(root)
  CSS.highlights.set('mail-search-match', highlight)
  return () => {
    if (CSS.highlights.get('mail-search-match') === highlight) CSS.highlights.delete('mail-search-match')
  }
}
