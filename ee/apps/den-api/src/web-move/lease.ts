import { MoveFailure } from "./move.js"

type State = { status: "stopped" | "provisioning"; stamp: Date }
export type Transition = (from: State, to: State) => Promise<boolean>

// Use the same exclusive stopped -> provisioning transition as a normal
// wake. The reconciler can recover a crashed job. Every renewal and release
// compares the full generation so a late job cannot undo that recovery.
export async function withMoveLease<T>(transition: Transition, updated: Date, run: (check: () => Promise<void>) => Promise<T>) {
  const stopped: State = { status: "stopped", stamp: updated }
  let held: State = { status: "provisioning", stamp: new Date() }
  if (!await transition(stopped, held)) throw new MoveFailure("computer_busy")
  let renewal = Promise.resolve()
  const check = () => {
    renewal = renewal.then(async () => {
      const next = { ...held, stamp: new Date(Math.max(Date.now(), held.stamp.getTime() + 1)) }
      if (!await transition(held, next)) throw new MoveFailure("lease_lost")
      held = next
    })
    return renewal
  }
  const timer = setInterval(() => { void check().catch(() => {}) }, 30_000)
  timer.unref()
  try {
    return await run(check)
  } finally {
    clearInterval(timer)
    await renewal
    if (!await transition(held, stopped)) throw new MoveFailure("lease_lost")
  }
}
