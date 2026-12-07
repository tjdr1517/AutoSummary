import type { DragEvent } from 'react'

export function fileDrop(onFiles: (files: File[]) => void, disabled = false) {
  const isFileDrag = (event: DragEvent<HTMLElement>) =>
    event.target instanceof Element && event.target.closest('[data-file-drop-zone]') === event.currentTarget && event.dataTransfer.types.includes('Files')
  return {
    'data-file-drop-zone': true,
    onDragOverCapture(event: DragEvent<HTMLElement>) {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      event.currentTarget.toggleAttribute('data-file-hover', !disabled)
    },
    onDragLeaveCapture(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.removeAttribute('data-file-hover')
    },
    onDropCapture(event: DragEvent<HTMLElement>) {
      event.currentTarget.removeAttribute('data-file-hover')
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (!disabled && event.dataTransfer.files.length) onFiles(Array.from(event.dataTransfer.files))
    }
  }
}
