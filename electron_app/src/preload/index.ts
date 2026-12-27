import type { ReportUpload, UploadProgress } from '../shared/upload-progress'
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { AppConfig, AppEventName, CoolCalendarApi, EventInput } from '../shared/types'

function droppedPath(file: File): string {
  const path = webUtils.getPathForFile(file)
  if (!path) throw new Error('탐색기에서 파일을 끌어다 놓아 주세요.')
  return path
}
async function uploadSource(file: File): Promise<string | Uint8Array> {
  const path = webUtils.getPathForFile(file)
  if (path) return path
  // Screenshots and images copied from a browser have no filesystem path.
  if (!file.type.startsWith('image/')) throw new Error('탐색기에서 파일을 끌어다 놓아 주세요.')
  if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('이미지는 0바이트보다 크고 20 MB 이하여야 합니다.')
  return new Uint8Array(await file.arrayBuffer())
}
function droppedPaths(files?: File[]): string[] | undefined {
  if (files === undefined) return undefined
  if (!Array.isArray(files)) throw new Error('파일을 다시 선택해 주세요.')
  return Array.from(files, droppedPath)
}
async function withUploadProgress<T>(report: ReportUpload | undefined, invoke: (id?: string) => Promise<T>): Promise<T> {
  if (!report) return invoke()
  const id = crypto.randomUUID()
  const listener = (_event: Electron.IpcRendererEvent, operation: string, progress: UploadProgress): void => {
    if (operation === id) report(progress)
  }
  ipcRenderer.on('file:upload-progress', listener)
  try { return await invoke(id) }
  finally { ipcRenderer.removeListener('file:upload-progress', listener) }
}
const api: CoolCalendarApi = {
  mailWindows: {
    prepare: kind => ipcRenderer.invoke('mail-window:prepare', kind),
    control: (id, action, motion) => ipcRenderer.invoke('mail-window:control', id, action, motion),
    onClosed: callback => {
      const listener = (_event: Electron.IpcRendererEvent, id: string): void => callback(id)
      ipcRenderer.on('mail-window:closed', listener)
      return () => ipcRenderer.removeListener('mail-window:closed', listener)
    }
  },
  drafts: {
    prepare: enabled => ipcRenderer.invoke('composer:prepare', enabled),
    open: (scope, request) => ipcRenderer.invoke('composer:open', scope, request),
    list: scope => ipcRenderer.invoke('composer:list', scope),
    remove: (scope, id) => ipcRenderer.invoke('composer:remove', scope, id),
    load: () => ipcRenderer.invoke('composer:load'),
    save: draft => ipcRenderer.invoke('composer:save', draft),
    close: () => ipcRenderer.invoke('composer:close'),
    pin: value => ipcRenderer.invoke('composer:pin', value)
  },
  testNotification: (kind, style) => ipcRenderer.invoke('notification:test', kind, style),
  updateNotificationTest: (kind, style) => ipcRenderer.invoke('notification:test-update', kind, style),
  updates: {
    status: () => ipcRenderer.invoke('updates:status'),
    check: () => ipcRenderer.invoke('updates:check'),
    remindLater: version => ipcRenderer.invoke('updates:remind-later', version),
    install: () => ipcRenderer.invoke('updates:install'),
    onChange: callback => {
      const listener = (_event: Electron.IpcRendererEvent, state: import('../shared/types').AppUpdateState): void => callback(state)
      ipcRenderer.on('updates:changed', listener)
      return () => ipcRenderer.removeListener('updates:changed', listener)
    }
  },
  school: {
    onChanged: (callback) => { const listener = (_event: Electron.IpcRendererEvent, live: boolean): void => callback(live); ipcRenderer.on('school:changed', listener); return () => ipcRenderer.removeListener('school:changed', listener) },
    onAnnouncement: (callback) => { const listener=(_event:Electron.IpcRendererEvent,id:string):void=>callback(id);ipcRenderer.on('school:announcement',listener);return()=>ipcRenderer.removeListener('school:announcement',listener) },
    onNotification: (callback) => { const listener=(_event:Electron.IpcRendererEvent,target:import('../shared/school').SchoolNotificationTarget):void=>callback(target);ipcRenderer.on('school:notification',listener);return()=>ipcRenderer.removeListener('school:notification',listener) },
    connection: () => ipcRenderer.invoke('school:connection'),
    discover: () => ipcRenderer.invoke('school:discover'),
    login: (input) => ipcRenderer.invoke('school:login', input),
    logout: () => ipcRenderer.invoke('school:logout'),
    setUnreadBadge: count => ipcRenderer.invoke('school:unread-badge', count),
    request: (action, input) => ipcRenderer.invoke('school:request', action, input),
    uploadNoticeImage: (channelId) => ipcRenderer.invoke('school:upload-notice-image', channelId),
    noticeImage: (fileId) => ipcRenderer.invoke('school:notice-image', fileId),
    attachmentImage: (source, fileId) => ipcRenderer.invoke('school:attachment-image', source, fileId),
    uploadChannel: (channelId, file, report) => withUploadProgress(report, async id => ipcRenderer.invoke('school:upload-channel', channelId, file === undefined ? undefined : await uploadSource(file), id)),
    downloadChannel: (fileId, name) => ipcRenderer.invoke('school:download-channel', fileId, name),
    upload: (taskId, conversationId) => ipcRenderer.invoke('school:upload', taskId, conversationId),
    chooseTaskFiles: (limit, files) => ipcRenderer.invoke('school:choose-task-files', limit, droppedPaths(files)),
    sendTaskFile: (id, taskId, conversationId) => ipcRenderer.invoke('school:send-task-file', id, taskId, conversationId),
    discardTaskFiles: (ids) => ipcRenderer.invoke('school:discard-task-files', ids),
    download: (fileId, name) => ipcRenderer.invoke('school:download', fileId, name)
  },
  workLinks: {
    localLinks: () => ipcRenderer.invoke('work-links:local'),
    getCollection: scope => ipcRenderer.invoke('work-links:collection',scope),
    change: (scope,change) => ipcRenderer.invoke('work-links:change',scope,change)
  },
  getSnapshot: () => ipcRenderer.invoke('app:get-snapshot'),
  getOverlaySnapshot: () => ipcRenderer.invoke('app:get-overlay-snapshot'),
  refresh: () => ipcRenderer.invoke('app:refresh'),
  getMessagePage: (request) => ipcRenderer.invoke('message:page', request),
  resolveMessagePreview: (scope, key, direction, memoId) => ipcRenderer.invoke('message:resolve-preview', scope, key, direction, memoId),
  checkDelivery: () => ipcRenderer.invoke('message:check-delivery'),
  sentCopies: (scope, request) => ipcRenderer.invoke('message:sent-copies', scope, request),
  getMessageArchives: scope => ipcRenderer.invoke('message:archives', scope),
  getArchivedMailboxes: () => ipcRenderer.invoke('message:archived-mailboxes'),
  updateArchiveFolder: (scope, change) => ipcRenderer.invoke('message:archive-folder', scope, change),
  saveMessageArchives: (scope, key, direction, selection) => ipcRenderer.invoke('message:archive-save', scope, key, direction, selection),
  saveConfig: (patch: Partial<AppConfig>) => ipcRenderer.invoke('config:save', patch),
  choosePath: (kind) => ipcRenderer.invoke('dialog:choose-path', kind),
  saveEvent: (input: EventInput) => ipcRenderer.invoke('event:save', input),
  trashEvent: (filePath) => ipcRenderer.invoke('event:trash', filePath),
  listTrash: () => ipcRenderer.invoke('event:list-trash'),
  restoreEvent: (filePath) => ipcRenderer.invoke('event:restore', filePath),
  deleteForever: (filePath) => ipcRenderer.invoke('event:delete-forever', filePath),
  setCompleted: (filePath, completed) => ipcRenderer.invoke('event:set-completed', filePath, completed),
  readSchoolDirectory: () => ipcRenderer.invoke('messenger:school-directory'),
  setRecipientFavorite: (scope, key, favorite) => ipcRenderer.invoke('message:recipient-favorite', scope, key, favorite),
  loginCoolMessenger: (input) => ipcRenderer.invoke('messenger:login', input),
  logoutCoolMessenger: () => ipcRenderer.invoke('messenger:logout'),
  downloadMessageAttachment: (key, index) => ipcRenderer.invoke('message:download-attachment', key, index),
  downloadMessageAttachments: (key, direction, indices, destination) => ipcRenderer.invoke('message:download-attachments', key, direction, indices, destination),
  getMessageAttachmentStatus: (key, direction) => ipcRenderer.invoke('message:attachment-status', key, direction),
  getMessageAttachmentPaths: (key, direction) => ipcRenderer.invoke('message:attachment-paths', key, direction),
  markMessageRead: (messageKey, scope) => ipcRenderer.invoke('message:mark-read', messageKey, scope),
  chooseMessageAssets: async (kind, files) => {
    const sources = kind === 'image' && files ? await Promise.all(files.map(uploadSource)) : droppedPaths(files)
    return ipcRenderer.invoke('message:choose-assets', kind, sources)
  },
  listMessageEmoticonPacks: () => ipcRenderer.invoke('message:emoticon-packs'),
  getMessageEmoticons: pack => ipcRenderer.invoke('message:emoticons', pack),
  getRecentMessageEmoticons: ids => ipcRenderer.invoke('message:recent-emoticons', ids),
  prepareMessageEmoticon: id => ipcRenderer.invoke('message:prepare-emoticon', id),
  discardMessageAssets: (ids) => ipcRenderer.invoke('message:discard-assets', ids),
  sendMessage: (input, report) => withUploadProgress(report, id => ipcRenderer.invoke('message:send', input, id)),
  recallMessage: (input) => ipcRenderer.invoke('message:recall', input),
  analyzeMessage: (messageKey) => ipcRenderer.invoke('ai:analyze', messageKey),
  dismissAiEventSuggestion: (messageKey) => ipcRenderer.invoke('ai:dismiss-event-suggestion', messageKey),
  syncGoogle: () => ipcRenderer.invoke('google:sync'),
  googleStatus: () => ipcRenderer.invoke('google:status'),
  connectGoogle: (copyLocal) => ipcRenderer.invoke('google:connect', copyLocal),
  disconnectGoogle: () => ipcRenderer.invoke('google:disconnect'),
  googleSources: (selected, scope) => ipcRenderer.invoke('google:sources', selected, scope),
  googleAuto: (enabled) => ipcRenderer.invoke('google:auto', enabled),
  showOverlay: (visible) => ipcRenderer.invoke('overlay:show', visible),
  showMain: () => ipcRenderer.invoke('window:show-main'),
  openExternal: (target) => ipcRenderer.invoke('shell:open', target),
  showItemInFolder: (target) => ipcRenderer.invoke('shell:show-item', target),
  getSurveyMessages: () => ipcRenderer.invoke('survey:messages'),
  createSurvey: input => ipcRenderer.invoke('survey:create',input),
  getSurvey: (key,direction) => ipcRenderer.invoke('survey:get',key,direction),
  replySurvey: (key,answers) => ipcRenderer.invoke('survey:reply',key,answers),
  cancelSurveyReply: key => ipcRenderer.invoke('survey:cancel-reply',key),
  surveyStatistics: (key,direction) => ipcRenderer.invoke('survey:statistics',key,direction),
  getMessageContent: (messageKey, direction, scope) => ipcRenderer.invoke('message:content', messageKey, direction, scope),
  previewReceivedMessage: () => ipcRenderer.invoke('message:print-preview'),
  listMessagePrinters: () => ipcRenderer.invoke('message:printers'),
  printReceivedMessage: printer => ipcRenderer.invoke('message:print', printer),
  saveMessagePrintPdf: (title, pdf) => ipcRenderer.invoke('message:save-print-pdf', title, pdf),
  setUiZoom: (scale) => webFrame.setZoomFactor(Math.min(1.35, Math.max(0.9, scale))),
  windowAction: (action) => ipcRenderer.invoke('window:action', action),
  on: (event: AppEventName, callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => callback(payload)
    ipcRenderer.on(event, listener)
    return () => ipcRenderer.removeListener(event, listener)
  }
}

contextBridge.exposeInMainWorld('coolcalendar', api)
