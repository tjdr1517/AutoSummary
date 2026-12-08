export interface UploadProgress {
  name: string
  sent: number
  total: number
}
export type ReportUpload = (progress: UploadProgress) => void
