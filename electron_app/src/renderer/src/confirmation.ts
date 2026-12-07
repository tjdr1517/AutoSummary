export interface ConfirmationOptions {
  title: string
  description?: string
  subject?: string
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
}
interface PendingConfirmation extends ConfirmationOptions { id: number; resolve: (confirmed: boolean) => void }
let pending: PendingConfirmation | null = null
let sequence = 0
const listeners = new Set<() => void>()
export const confirmationSnapshot = (): PendingConfirmation | null => pending
export function subscribeConfirmation(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } }
export function confirmAction(options: ConfirmationOptions): Promise<boolean> {
  // Ignore repeated triggers while the decision dialog owns focus.
  if (pending) return Promise.resolve(false)
  return new Promise(resolve => { pending = { ...options, id: ++sequence, resolve }; listeners.forEach(listener => listener()) })
}
export function settleConfirmation(id: number, confirmed: boolean): void {
  if (!pending || pending.id !== id) return
  const request = pending
  pending = null
  listeners.forEach(listener => listener())
  request.resolve(confirmed)
}
