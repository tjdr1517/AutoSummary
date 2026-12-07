const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('schoolConsole', {
  snapshot: () => ipcRenderer.invoke('console:snapshot'),
  refresh: () => ipcRenderer.invoke('console:refresh'),
  start: () => ipcRenderer.invoke('console:start'),
  stop: () => ipcRenderer.invoke('console:stop'),
  restart: () => ipcRenderer.invoke('console:restart'),
  account: (form) => ipcRenderer.invoke('console:account', form),
  backup: () => ipcRenderer.invoke('console:backup'),
  openBackups: () => ipcRenderer.invoke('console:open-backups'),
  openPreview: () => ipcRenderer.invoke('console:open-preview'),
  setNetwork: (form) => ipcRenderer.invoke('console:set-network', form),
  buildRelease: (version) => ipcRenderer.invoke('console:build-release', version),
  showArtifact: () => ipcRenderer.invoke('console:show-artifact'),
  copy: () => ipcRenderer.invoke('console:copy'),
  releaseStatus: () => ipcRenderer.invoke('console:release-status'),
  releaseLogin: (credentials) => ipcRenderer.invoke('console:release-login', credentials),
  releaseLogout: () => ipcRenderer.invoke('console:release-logout'),
  releaseChoose: () => ipcRenderer.invoke('console:release-choose'),
  releaseUseBuild: () => ipcRenderer.invoke('console:release-use-build'),
  releaseUpload: (notes) => ipcRenderer.invoke('console:release-upload', notes),
  releaseDownload: (id) => ipcRenderer.invoke('console:release-download', id),
  releasePublish: (id) => ipcRenderer.invoke('console:release-publish', id),
  openLogs: () => ipcRenderer.invoke('console:open-logs'),
  openConfig: () => ipcRenderer.invoke('console:open-config'),
  subscribe: (callback) => ipcRenderer.on('console:snapshot', (_event, snapshot) => callback(snapshot))
})
