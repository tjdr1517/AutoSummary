import { contextBridge, ipcRenderer } from 'electron'
import type { PopupContent } from '../shared/notification-style'

contextBridge.exposeInMainWorld('noticePopup', {
  content: () => ipcRenderer.invoke('popup:content'),
  ready: () => ipcRenderer.send('popup:ready'),
  open: () => ipcRenderer.send('popup:action', 'open'),
  dismiss: () => ipcRenderer.send('popup:action', 'dismiss'),
  onChange: (callback: (content: PopupContent) => void) => { ipcRenderer.on('popup:changed', (_event, content: PopupContent) => callback(content)) },
  onSound: (callback: (source: string) => void) => { ipcRenderer.on('popup:sound', (_event, source: string) => callback(source)) }
})
