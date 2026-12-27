const minute = 60_000
const day = 24 * 60 * minute

// The server repeats unread memos from the lower bound, even when it ignores
// the upper bound. Once connected, retain the usual current-hour replay.
// Overlap the last completed poll across hour, midnight and wake boundaries.
export function inboxSince(now: number, confirmed?: number): number {
  const hour = new Date(now)
  hour.setMinutes(0, 0, 0)
  if (!confirmed || !Number.isSafeInteger(confirmed) || confirmed > now || confirmed < 0) return now - 7 * day
  return Math.min(hour.getTime(), confirmed - 2 * minute)
}

export type InboxPoll = { from: number; through: number; statusReceived: boolean }

// Poll responses carry no request id. Bind a single status + queue response
// to one connection and never checkpoint a live notification or a partial save.
export class InboxSync {
  // The server has no request id. Keep sending the regular minute polls,
  // but all overlapping replies can prove at most the oldest request time.
  // Constant space even if status or queue frames go missing for hours.
  private pending?: { from: number; through: number; outstanding: number; statuses: number }
  private confirmed?: number
  private persisted?: number
  private writing?: InboxPoll

  constructor(checkpoint?: number) {
    this.confirmed = this.persisted = checkpoint
  }

  start(now: number): InboxPoll | undefined {
    if (this.writing) return
    const pending = this.pending ??= { from: inboxSince(now, this.confirmed), through: now, outstanding: 0, statuses: 0 }
    pending.through = Math.min(pending.through, now)
    pending.from = inboxSince(now, this.confirmed)
    pending.outstanding++
    return { from: pending.from, through: now, statusReceived: false }
  }

  status(): void {
    const pending = this.pending
    if (pending && pending.statuses < pending.outstanding) pending.statuses++
  }

  take(): InboxPoll | undefined {
    const pending = this.pending
    if (!pending?.statuses) return
    pending.statuses--
    if (--pending.outstanding === 0) this.pending = undefined
    // The caller still saves the entire packet while a previous save is
    // running. Only one completion at a time may advance the checkpoint.
    if (this.writing) return
    this.writing = { from: pending.from, through: pending.through, statusReceived: true }
    return this.writing
  }

  async finish(poll: InboxPoll, saved: boolean, persist: (at: number) => Promise<void>): Promise<void> {
    if (this.writing !== poll) return
    try {
      if (!saved) return
      // A crash between checkpoints only causes another overlapping request.
      // Avoid an extra disk transaction on every idle status response.
      if (!this.persisted || poll.through < this.persisted || poll.through - this.persisted >= 5 * minute) {
        await persist(poll.through)
        this.persisted = poll.through
      }
      this.confirmed = poll.through
    } finally {
      this.writing = undefined
    }
  }
}
