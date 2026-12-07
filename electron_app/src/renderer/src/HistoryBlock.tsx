import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

// Keep measured space for distant history while releasing its message controls.
// Overscan keeps ordinary scrolling, keyboard focus and newly loaded anchors live.
export function HistoryBlock({ root, keepVisible, render }: {
  root: RefObject<HTMLDivElement | null>; keepVisible: boolean; render: () => ReactNode
}): React.JSX.Element {
  const element = useRef<HTMLDivElement>(null)
  const height = useRef(0), width = useRef(0), nearby = useRef(true)
  const [visible, setVisible] = useState(true)
  const show = visible || keepVisible
  useLayoutEffect(() => {
    const node = element.current
    if (!node) return
    const observer = new ResizeObserver(() => {
      const bounds = node.getBoundingClientRect()
      if (show) height.current = bounds.height
      if (width.current && width.current !== bounds.width && !show) setVisible(true)
      width.current = bounds.width
    })
    if (show) height.current = node.getBoundingClientRect().height
    observer.observe(node)
    return () => observer.disconnect()
  }, [show])
  useEffect(() => {
    const node = element.current
    if (!node || !root.current) return
    const update = (): void => setVisible(nearby.current || node.contains(document.activeElement) || !height.current)
    const observer = new IntersectionObserver(([entry]) => { nearby.current = entry.isIntersecting; update() }, {
      root: root.current, rootMargin: '1200px 0px'
    })
    const blur = (): void => { requestAnimationFrame(update) }
    observer.observe(node); node.addEventListener('focusout', blur)
    return () => { observer.disconnect(); node.removeEventListener('focusout', blur) }
  }, [root, show])
  return <div ref={element} className="channel-history-block" style={{ display: 'flow-root', ...(!show ? { height: height.current } : {}) }}>
    {show ? render() : null}
  </div>
}
