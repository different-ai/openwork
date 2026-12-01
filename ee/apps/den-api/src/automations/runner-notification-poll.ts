const MIN_POLL_MS = 1_000
const FALLBACK_POLL_MS = 15_000
const SIGNALLED_POLL_MS = 60_000
export const RUNNER_KEEPALIVE_INTERVAL_MS = 15_000

export class RunnerNotificationPoll {
  private lastReadAt = -Infinity
  private interval = MIN_POLL_MS

  remaining(now: number, hasPubSub: boolean) {
    const interval = Math.min(this.interval, hasPubSub ? SIGNALLED_POLL_MS : FALLBACK_POLL_MS)
    return Math.max(0, this.lastReadAt + interval - now)
  }

  recordRead(now: number, receivedNotifications: boolean) {
    this.lastReadAt = now
    this.interval = receivedNotifications ? MIN_POLL_MS : Math.min(this.interval * 2, SIGNALLED_POLL_MS)
  }
}
