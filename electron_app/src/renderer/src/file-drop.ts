import type { DragEvent } from 'react'

function attachmentIcons(zone: HTMLElement) {
  return Array.from(zone.querySelectorAll<SVGSVGElement>('[data-attachment-row] > svg:first-child'))
    .filter(icon => icon.closest('[data-file-drop-zone]') === zone)
}

function flyToAttachment(icon: SVGSVGElement, x: number, y: number) {
  const rect = icon.getBoundingClientRect()
  const endX = rect.left + rect.width / 2
  const endY = rect.top + rect.height / 2
  // A collapsed or scrolled-out row has no visible landing point.
  if (!rect.width || !icon.parentElement?.contains(document.elementFromPoint(endX, endY))) return

  const chip = document.createElement('span')
  chip.className = 'file-drop-flight'
  chip.setAttribute('aria-hidden', 'true')
  chip.style.left = `${rect.left}px`
  chip.style.top = `${rect.top}px`
  chip.style.width = `${rect.width}px`
  chip.style.height = `${rect.height}px`
  chip.append(icon.cloneNode(true))
  document.body.append(chip)
  const dx = x - endX, dy = y - endY
  const flight = chip.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(1.55) rotate(-9deg)` },
    { transform: `translate(${dx * .5}px, ${dy * .5 - 16}px) scale(1.3) rotate(-4deg)`, offset: .5 },
    { transform: 'none' }
  ], { duration: 360, easing: 'cubic-bezier(.25,.65,.35,1)' })
  flight.onfinish = flight.oncancel = () => chip.remove()
}

export function fileDrop(onFiles: (files: File[]) => void | Promise<unknown>, disabled = false) {
  const isFileDrag = (event: DragEvent<HTMLElement>) =>
    event.target instanceof Element && event.target.closest('[data-file-drop-zone]') === event.currentTarget && event.dataTransfer.types.includes('Files')
  return {
    'data-file-drop-zone': true,
    onDragOverCapture(event: DragEvent<HTMLElement>) {
      if (!isFileDrag(event)) {
        event.currentTarget.removeAttribute('data-file-hover')
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      if (!disabled && !event.currentTarget.hasAttribute('data-file-hover')) {
        event.currentTarget.toggleAttribute('data-file-compact', event.currentTarget.clientHeight < 110)
      }
      event.currentTarget.toggleAttribute('data-file-hover', !disabled)
    },
    onDragLeaveCapture(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.removeAttribute('data-file-hover')
    },
    async onDropCapture(event: DragEvent<HTMLElement>) {
      event.currentTarget.removeAttribute('data-file-hover')
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (disabled || !event.dataTransfer.files.length) return
      const zone = event.currentTarget
      const { clientX, clientY } = event
      const previous = new Set(attachmentIcons(zone))
      zone.setAttribute('data-file-pending', '')
      try {
        await onFiles(Array.from(event.dataTransfer.files))
        requestAnimationFrame(() => {
          if (!zone.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return
          const added = attachmentIcons(zone).find(icon => !previous.has(icon))
          if (added) flyToAttachment(added, clientX, clientY)
        })
      } finally {
        zone.removeAttribute('data-file-pending')
      }
    }
  }
}
