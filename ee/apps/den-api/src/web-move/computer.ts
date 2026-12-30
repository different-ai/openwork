import type { SandboxHandle, SandboxProvider, SandboxRef } from "@openwork/sandbox"
import { MoveFailure } from "./move.js"

type Computer = Pick<SandboxProvider, "get" | "start" | "inspect" | "stop"> & Partial<Pick<SandboxProvider, "blocks" | "describe">>

function checkIdentity(handle: SandboxHandle | null, ref: SandboxRef): asserts handle is SandboxHandle {
  if (!handle || handle.ref.providerId !== ref.providerId || !ref.ref.sandboxId || handle.ref.ref.sandboxId !== ref.ref.sandboxId) {
    throw new MoveFailure("computer_changed")
  }
}

// Use the exact provider record. The usual workspace boot path may replace
// an older image or restore a checkpoint over the last local state.
export async function withStoppedComputer<T>(
  provider: Computer, ref: SandboxRef, checkLease: () => Promise<void>, visit: (handle: SandboxHandle, stoppedAtMs: number) => Promise<T>,
) {
  const handle = await provider.get(ref)
  checkIdentity(handle, ref)
  if (handle.state !== "stopped" && handle.state !== "archived") throw new MoveFailure("computer_not_stopped")
  const stoppedAtMs = Date.now()
  await checkLease()
  try {
    await provider.start(handle, { timeoutMs: 180_000 })
    const current = await provider.inspect(handle)
    checkIdentity(current, ref)
    if (current.state !== "running") throw new MoveFailure("computer_not_ready")
    await checkLease()
    return await visit(current, stoppedAtMs)
  } finally {
    await checkLease()
    const current = await provider.inspect(handle)
    checkIdentity(current, ref)
    if (current.state === "running") {
      if (provider.blocks?.pause && provider.describe?.().memorySnapshotRestore) {
        await provider.blocks.pause(current, { timeoutMs: 120_000 })
      } else {
        await provider.stop(current, { timeoutMs: 120_000 })
      }
    } else if (!["stopped", "archived"].includes(current.state)) throw new MoveFailure("stop_unconfirmed")
  }
}
