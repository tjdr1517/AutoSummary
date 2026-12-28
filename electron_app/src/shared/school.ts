import type { ReportUpload } from './upload-progress'
export interface CollectionColumn { answerField?: boolean; example?: string; label: string; type: 'text' | 'number' | 'date' | 'select'; required: boolean; options: string[] }
export interface TaskCollection { title: string; columns: CollectionColumn[]; responses: Array<{userId: string; rows: string[][]; version: number; updatedAt: string}>; members: Array<{userId: string; name: string; status: WorkStatus}> }
export type WorkStatus = 'todo' | 'doing' | 'review' | 'done'
export interface SchoolProfile {
  extension: string
  assignment: 'unset' | 'homeroom' | 'assistant' | 'none'
  grade: number | null
  classroom: number | null
  jobTitle: string
  avatarVersion: string
  version: number
}
export interface SchoolUser {
  calendarPending?: boolean
  profile?: SchoolProfile
  id: string
  username: string
  name: string
  department: string
  role: 'admin' | 'member' | 'timetable_manager'
  active: boolean
  mustChangePassword: boolean
}
export interface TaskDocument { name: string; data: string; revision?: number; templateRevision?: number }
export interface SchoolTask {
  pendingCorrections?: AssignmentCorrection[]
  assignmentReply?: string
  documentName?: string
  id: string
  creatorId: string
  title: string
  description: string
  richDescription?: RichNode | null
  submissionCheck?: boolean
  collectionColumns?: CollectionColumn[] | null
  kind: 'shared' | 'submission'
  dueDate: string
  dueTime: string
  status: WorkStatus
  version: number
  createdAt: string
  updatedAt: string
  archived?: boolean
  approvalRequired?: boolean
  sharedChannelId?: string | null
  remindersEnabled?: boolean
  source?: { channelId: string; messageId: string; rootId: string; channelName: string } | null
  members: Array<{ userId: string; role: 'assignee' | 'participant'; status: WorkStatus }>
  detailsOmitted?: boolean
  commentCount?: number
  lastComment?: { body: string; authorId: string }
  participated?: boolean
  comments: Array<{ richBody?: RichNode; id: string; authorId: string; body: string; createdAt: string; conversationId?: string | null }>
  files: Array<{ id: string; isDocument?: number; authorId: string; name: string; size: number; createdAt: string; conversationId?: string | null }>
}
export interface SchoolChannel {
  protected?: boolean
  defaultChannel?: boolean; lockLeave?: boolean
  id: string
  name: string
  description: string
  visibility: 'school' | 'private'
  creatorId: string | null
  passwordProtected?: boolean
  managerIds?: string[]
  canManage?: boolean
  archived?: boolean
  version?: number
  announcements?: boolean
  pendingAnnouncements?: number
  direct?: boolean
  hidden?: boolean
  historyRevision?: { messages: number; edits: number }
  lastReadSeq?: number
  joined?: boolean
  starred?: boolean
  memberIds: string[]
  unread: number
  latestUnreadMessage?: { id: string; seq: number; body: string; authorId: string; createdAt: string } | null
  lastMessage: { body: string; authorId: string; createdAt: string } | null
}
export interface ChannelFile { id: string; name: string; size: number; createdAt: string }
export interface ChannelPoll {
  options: string[]; anonymous: boolean; multiple: boolean; resultsAfterClose: boolean; closesAt: string | null
  mine: number[]; participants: number; closed: boolean; results: Array<{count:number; voterIds?:string[]}> | null
}
export interface ChannelMessage { poll?: ChannelPoll; announcement?: AnnouncementSummary; announcementId?: string; version?: number; editedAt?: string; deleted?: boolean; pinned?: boolean; reactions?: Array<{emoji:string;userId:string}>; parentId?: string | null; replyCount?: number; lastReplySeq?: number; lastReplyAt?: string | null; files?: ChannelFile[]; seq: number; id: string; authorId: string; body: string; createdAt: string }
export interface ChannelHistory { moreNewer?: boolean; unreadFrom?: number; messages: ChannelMessage[]; hasMore: boolean; nextAfter?: number; threadUpdates?: Array<{ id: string; replyCount: number; lastReplySeq: number; lastReplyAt: string | null }> }
export interface ThreadHistory extends ChannelHistory { root: ChannelMessage; followed: boolean }
export interface ThreadActivity { rootId: string; channelId: string; body: string; authorId: string; unread: number; lastReplyAt: string }
export interface SchoolMessageNotification { messageId: string; channelId: string; rootId: string; seq: number; authorId: string; body: string; kind: 'mention' | 'reply' | 'direct' }
export interface SchoolNotificationTarget { calendarEventId?: string; channelId?: string; rootId?: string; taskId?: string }
export interface TaskNotification { id: number; taskId: string; message: string; createdAt: string; commentId?: string | null; conversationId?: string | null }
export interface TeacherTimetable { number: number; name: string; slots: string[]; userId: string | null }
export type TimetableChoice = Pick<TeacherTimetable, 'number' | 'name'>
export interface TimetableChoices { rows: TimetableChoice[]; current: TimetableChoice | null }
export interface TimetableRoster { revision: number; source: string; rows: TeacherTimetable[] }
export interface SchoolSnapshot {
  schoolNotes?: {unread:number; inbox:number; sent:number}
  workLinksRevision?: number
  myTimetable?: string[] | null
  taskRevision?: string
  calendarImports?: boolean
  calendarDocumentImportEnabled?: boolean
  calendarAlerts?: CalendarAlert[]
  calendar?: SchoolCalendar
  calendarUnchanged?: boolean
  tasksUnchanged?: boolean
  directoryRevision?: string
  directoryUnchanged?: boolean
  organization?: SchoolSettings & { groups?: {name: string; userIds: string[]}[]; coolOrder?: {name:string; label:string}[] }
  capabilities?: { taskDocuments?: boolean; timetableChanges?: boolean; timetableSelection?: boolean; teacherTimetables?: boolean; taskRecipientAdditions?: boolean; taskGroupChat?: boolean; taskRichComments?: boolean; taskRichText?: boolean; submissionCheck?: boolean; taskCollection?: boolean; administration?: boolean; organizationManagement?: boolean; coolDirectory?: boolean; noteCc?: boolean; mailBackupImport?: boolean; mailBackupFiles?: boolean; profiles?: boolean; taskDeltas?: boolean; taskSummaries?: boolean; announcements?: boolean; announcementOptions?: boolean; announcementRichText?: boolean; announcementAuthorFilter?: boolean; announcementReadFilter?: boolean; collaboration?: boolean; channelFiles?: boolean; channelOrganization?: boolean; channelManagement?: boolean; defaultChannels?: boolean; channelAccessSettings?: boolean; directHiding?: boolean; channelPolls?: boolean; taskAnswers?: boolean; shortAnswerForms?: boolean; mixedAnswerForms?: boolean; threads?: boolean; taskLists?: boolean; taskReminders?: boolean; taskNotificationRead?: boolean; submissionConversations?: boolean; channelWideMentions?: boolean }
  user: SchoolUser
  users: SchoolUser[]
  /** Accounts with an authenticated server connection in the last 45 seconds. */
  onlineUserIds?: string[]
  tasks: SchoolTask[]
  channels?: SchoolChannel[]
  threadActivity?: ThreadActivity[]
  notificationMessages?: SchoolMessageNotification[]
  pendingAnnouncements?: AnnouncementSummary[]
  announcementNotifications?: AnnouncementSummary[]
  mentions?: Array<{messageId:string;channelId:string;rootId:string;body:string;authorId:string}>
  notifications: TaskNotification[]
  serverTime: string
}
export interface SchoolConnection {
  hasSavedPassword?: boolean
  eventsConnected?: boolean
  serverUrl: string
  bundledServerUrl?: string
  username: string
  authenticated: boolean
}
export interface DiscoveredSchoolServer { url: string; name: string }
export interface SchoolSearchResult { id:string;kind:'message'|'file'|'task';body:string;channelId?:string;channelName?:string;rootId?:string;messageId?:string;taskId?:string;authorId:string;createdAt:string;size?:number }
export interface AnnouncementSummary { isRead?: boolean; category?: string; requiresAcknowledgment?: boolean; audienceMode?: 'all' | 'selected'; audienceLabel?: string; audienceCount?: number; replyCount?: number; id: string; channelId: string; authorId: string; title: string; endDate: string; createdAt: string; archived: boolean; eligible: boolean; acknowledgedAt: string | null; targetCount: number; acknowledgedCount: number }
export interface RichNode { type: string; text?: string; attrs?: Record<string, unknown>; marks?: Array<{ type: string; attrs?: Record<string, unknown> }>; content?: RichNode[] }
export interface Announcement extends AnnouncementSummary { body: string; richBody?: RichNode | null; canManage: boolean; files: ChannelFile[]; recipients?: Array<{userId: string; acknowledgedAt: string | null}> }
export interface AssignmentCorrection {
  id: string
  requesterId: string
  reason: 'wrong' | 'exempt'
  note: string
  suggestedId: string | null
  noticeId: number
}
export type PublicCalendar = 'official' | 'staff'
export type CalendarKind = PublicCalendar | 'grade' | 'department'
export type CalendarRole = 'reader'|'writer'|'manager'
export interface CalendarGroup {
  canDelete?: boolean
  ownerId?: string | null
  invitedIds?: string[]
  muted?: boolean
  source?: 'department'|'group'|'grade'|'cool'|'archive'|null
  role?: CalendarRole
  defaultRole?: 'reader'|'writer'
  roles?: Record<string,CalendarRole>
  id: string
  kind: 'grade' | 'department'
  name: string
  members: string[]
}
export interface CalendarAlert {
  announcementId?: string
  id: number
  eventId: string
  kind: CalendarKind
  groupId?: string
  title: string
  actor: string
  action: 'create' | 'update' | 'delete'
  previous?: string
  current?: string
  createdAt: string
}
export interface SchoolEvent {
  importBatch?: string
  importSource?: 'document' | 'neis'
  groupId?: string
  announcementId?: string
  selectedAudience?: boolean
  id: string
  kind: CalendarKind
  author: string
  version: number
  title: string
  description: string
  date: string
  endDate: string
  allDay: boolean
  timeText: string
  endTimeText: string
}
export interface SchoolCalendar {
  memberScope?: boolean
  staffCanCreate?: boolean
  invitations?: Array<{id:string;name:string;inviter:string}>
  revision: string
  groupAccess?: boolean
  groups?: CalendarGroup[]
  policies: Record<PublicCalendar, 'all' | string[]>
  events: SchoolEvent[]
}
export type SchoolAction = 'admin-calendar' | 'calendar-import' | 'change-calendar' | 'save-archive-file' | 'attach-archive-file' | 'export-cool-udb' | 'export-archive' | 'school-notes' | 'school-note' | 'send-school-note' | 'read-school-note' | 'download-note-file' | 'export-school-notes' | 'export-cool-directory' | 'import-mail-backup' | 'admin-organization' | 'save-organization' | 'admin-cool-directory' | 'save-cool-directory' | 'import-accounts' | 'account-template' | 'request-assignment-correction' | 'resolve-assignment-correction' | 'task-document' | 'save-task-document' | 'timetable-day' | 'timetable-week' | 'change-timetable' | 'cancel-timetable-change' | 'timetable-choices' | 'select-timetable' | 'admin-timetables' | 'choose-timetable' | 'export-timetable' | 'save-timetables' | 'task-collection' | 'save-task-collection' | 'export-task-collection' | 'admin-overview' | 'admin-items' | 'admin-settings' | 'admin-update-item' | 'admin-backup' | 'admin-sessions' | 'update-profile' | 'profile-avatar' | 'update-channel' | 'archive-channel' | 'remove-channel-member' | 'set-channel-manager' | 'read-announcement' | 'announcements' | 'announcement' | 'create-announcement' | 'acknowledge-announcement' | 'archive-announcement' | 'desktop-alert' | 'search' | 'direct' | 'read-mention' | 'message-updates' | 'edit-message' | 'delete-message' | 'vote-poll' | 'close-poll' | 'react-message' | 'pin-message' | 'archive-task' | 'snapshot' | 'create-task' | 'update-task' | 'status' | 'comment' | 'create-user' | 'update-user' | 'password' | 'read-notifications' | 'create-channel' | 'channel-messages' | 'send-channel-message' | 'read-channel' | 'discard-channel-file' | 'browse-channels' | 'join-channel' | 'leave-channel' | 'star-channel' | 'set-direct-hidden' | 'invite-channel' | 'thread-messages' | 'read-thread' | 'follow-thread'
export interface PendingTaskFile { id: string; name: string; size: number }
export interface SchoolApi {
  setUnreadBadge: (count: number) => Promise<void>
  onChanged?: (callback: (live: boolean) => void) => () => void
  onNotification?: (callback: (target: SchoolNotificationTarget) => void) => () => void
  onAnnouncement?: (callback: (id: string) => void) => () => void
  connection: () => Promise<SchoolConnection>
  discover: () => Promise<DiscoveredSchoolServer[]>
  login: (input: { serverUrl: string; username: string; password: string; rememberPassword?: boolean; useSavedPassword?: boolean }) => Promise<SchoolConnection>
  logout: () => Promise<void>
  request: <T = unknown>(action: SchoolAction, input?: Record<string, unknown>) => Promise<T>
  upload: (taskId: string, conversationId?: string) => Promise<boolean>
  chooseTaskFiles: (limit: number, dropped?: File[]) => Promise<PendingTaskFile[]>
  sendTaskFile: (id: string, taskId: string, conversationId?: string) => Promise<void>
  discardTaskFiles: (ids: string[]) => Promise<void>
  uploadNoticeImage: (channelId: string) => Promise<{file: ChannelFile; dataUrl: string} | null>
  noticeImage: (fileId: string) => Promise<string>
  attachmentImage: (source: 'note' | 'channel', fileId: string) => Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }>
  uploadChannel: (channelId: string, dropped?: File, onProgress?: ReportUpload) => Promise<ChannelFile | null>
  downloadChannel: (fileId: string, name: string) => Promise<boolean>
  download: (fileId: string, name: string) => Promise<boolean>
}

export interface SchoolSettings {
  noteMode?: 'cool' | 'school'
  name: string; description: string; version: number; memberPrivateChannels: boolean; memberTasks: boolean; memberAnnouncements: boolean; readOnly: boolean; sessionDays: number; auditRetentionDays?: number
}
export interface OrganizationUnit {
  kind: 'department' | 'group'
  name: string
  userIds: string[]
  secondaryIds?: string[]
}
export interface OrganizationRoster {
  supportsSecondary?: boolean
  version: string
  units: OrganizationUnit[]
  users: Pick<SchoolUser, 'id' | 'name' | 'username' | 'department' | 'active'>[]
  linkedNames: string[]
}

export interface ClientVersionReport {
  userId: string
  version: string
  status: 'current' | 'outdated' | 'newer' | 'development' | 'unpublished'
  seenAt: number
}
export interface AdminOverview {
  clientVersions?: { published?: string; supported: boolean; reports: ClientVersionReport[] }
  timetables?: { total: number; linked: number }
  recentAudit?: Array<{ id: number; actorName: string; action: string; targetLabel?: string; createdAt: string }>
  loginSessions?: Array<{ userId: string; count: number; expiresAt: number }>
  onlineUserIds?: string[]
  settings: SchoolSettings
  counts: { users: number; activeUsers: number; admins: number; online: number; channels: number; activeTasks: number; overdueTasks: number; announcements: number; unconfirmedAnnouncements?: number; sessions: number }
  storage: { taskCount: number; taskBytes: number; channelCount: number; channelBytes: number; databaseBytes: number }
  backups: Array<{ name: string; bytes: number; createdAt: string }>
  backupAvailable: boolean; backupRunning: boolean; uptimeSeconds: number; serverTime: string
}
export type AdminItemKind = 'channels' | 'announcements' | 'tasks' | 'audit'
export interface AdminItem {
  canSetProtection?: boolean; builtIn?: boolean
  canChangeVisibility?: boolean
  defaultChannel?: boolean; lockLeave?: boolean
  id: string; title: string; ownerId: string; archived: boolean; version: number; createdAt: string
  description?: string; visibility?: string; protected?: boolean; memberIds?: string[]; memberCount?: number
  dueDate?: string; dueTime?: string; category?: string; audienceLabel?: string; targetCount?: number; acknowledgedCount?: number; kind?: string; status?: WorkStatus
  actorName?: string; action?: string; target?: string; targetLabel?: string
}
export interface AdminItems { items: AdminItem[]; total: number; hasMore: boolean }

export interface TimetableLeg {
  number: number; name: string; userId: string; date: string; period: number
  before: string; after: string; label: string; peer: string; changeId?: string
}
export interface TimetableChange {
  id: string; kind: 'cover' | 'cancel' | 'exchange'; reason: string; legs: TimetableLeg[]
  createdBy: string; createdAt: string; cancelledBy: string | null; cancelledAt: string | null
}
export interface TimetableDay {
  date: string; revision: number; rows: (TeacherTimetable & { annotations: (TimetableLeg | null)[] })[]
  changes: TimetableChange[]
}
export interface TimetableWeek { dates: string[]; slots: string[] | null; annotations: (TimetableLeg | null)[] }
