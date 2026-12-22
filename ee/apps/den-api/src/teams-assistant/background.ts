import type { SlackRunner } from "../slack-assistant/headless.js"

const MIN_POLL_MS = 1_000
const MAX_POLL_MS = 10_000
const MAX_WATCH_MS = 24 * 60 * 60_000
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["completed", "failed", "aborted"])
const UNAVAILABLE = "I couldn't check the remaining background results."

function untilAborted<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    void Promise.resolve().then(() => {
      signal.throwIfAborted()
      return run()
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener("abort", abort, { once: true })
  })
}

export async function watchTeamsBackground(input: {
  runner: SlackRunner
  sessionId: string
  messageId: string
  progress: (text: string) => Promise<void>
  signal: AbortSignal
}): Promise<string> {
  const { runner, sessionId, messageId, progress } = input
  const timeout = AbortSignal.timeout(MAX_WATCH_MS)
  const signal = AbortSignal.any([input.signal, timeout])
  const processed = new Set<string>()
  const results: string[] = []
  const combined = (note?: string) => [...results, ...(note ? [note] : [])].join("\n\n")
  let pollMs = MIN_POLL_MS
  let announced = false

  try {
    for (;;) {
      const background = await untilAborted(signal, () => runner.background({ sessionId, messageId }))
      signal.throwIfAborted()
      let retryAfterMs: number | undefined
      if (!background.ok) {
        if (background.error === "unknown_session" || !background.retryable) return combined(UNAVAILABLE)
        retryAfterMs = background.retryAfterMs
      } else {
        const tasks = new Map(background.tasks.map((task) => [task.id, task]))
        const reportOf = new Map(background.reports.map((report) => [report.task, report.id]))
        for (const report of background.reports) {
          if (processed.has(report.id) || !TERMINAL_STATUSES.has(report.status)) continue
          const title = tasks.get(report.task)?.title || report.title
          const missing = title ? `I couldn't bring back the result of “${title}”.` : "I couldn't bring back a background result."
          if (report.status === "completed") {
            const written = await untilAborted(signal, () => runner.turnText({ sessionId, messageId: report.id }))
            signal.throwIfAborted()
            if (!written.ok && written.retryable && written.error !== "unknown_session") {
              if (Number.isFinite(written.retryAfterMs)) retryAfterMs = Math.max(retryAfterMs ?? 0, written.retryAfterMs ?? 0)
              continue
            }
            results.push((written.ok && written.text.trim()) || missing)
          } else if (report.status === "failed") {
            results.push(missing)
          }
          processed.add(report.id)
        }
        if (background.tasks.every((task) => task.status === "aborted" || processed.has(reportOf.get(task.id) ?? ""))) return combined()
        if (!announced) {
          await untilAborted(signal, () => progress("Still working in the background. I'll reply here when it's done."))
          announced = true
        }
      }
      const waitMs = Number.isFinite(retryAfterMs) ? Math.min(MAX_POLL_MS, Math.max(pollMs, retryAfterMs ?? 0)) : pollMs
      await wait(waitMs, signal)
      pollMs = Math.min(MAX_POLL_MS, pollMs * 2)
    }
  } catch (error) {
    input.signal.throwIfAborted()
    if (timeout.aborted) return combined("I stopped waiting for the remaining background results.")
    throw error
  }
}
