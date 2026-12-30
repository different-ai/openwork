import { createHash } from "node:crypto"
import { parseArgs } from "node:util"
import type { WebHistoryReceipt as Receipt, WebHistoryTransfer } from "../web-history/index.js"

type Actor = { organizationId: string; userId: string }
type Mode = "inspect" | "copy" | "verify"
type Request = { owner: string; mode: Mode; expectedDigest?: string; awaitSwitch?: boolean; divergentHistory?: "preserve" }
type Source = Actor & { stoppedAtMs: number; databases: readonly string[]; check(): Promise<void>; backup(): Promise<void> }

export type MoveDependencies = {
  withSource<T>(owner: string, visit: (source: Source) => Promise<T>): Promise<T>
  awaitSwitch?(actor: Actor, receipt: Receipt): Promise<void>
  transfer(input: WebHistoryTransfer): Promise<Receipt>
}

export class MoveFailure extends Error {}

export function ownerFingerprint({ organizationId, userId }: Actor) {
  return createHash("sha256").update(`${organizationId}:${userId}`).digest("hex")
}

const hash = /^[a-f0-9]{64}$/

export function parseMove(args: string[]): Request {
  const [mode, ...flags] = args
  const { values, tokens } = parseArgs({ args: flags, tokens: true, options: {
    owner: { type: "string" }, expect: { type: "string" }, apply: { type: "boolean" },
    "await-switch": { type: "boolean" }, "preserve-divergent": { type: "boolean" },
  } })
  const { owner, expect, apply } = values
  if (tokens.length !== Object.keys(values).length || !owner || !hash.test(owner)
    || (mode !== "inspect" && mode !== "copy" && mode !== "verify")
    || (values["await-switch"] && !apply) || (apply && mode !== "copy") || (mode !== "inspect" && !expect)
    || (expect !== undefined && !hash.test(expect))) throw new MoveFailure("invalid_arguments")
  return {
    mode: mode === "copy" && !apply ? "inspect" : mode, owner, expectedDigest: expect, awaitSwitch: values["await-switch"],
    divergentHistory: values["preserve-divergent"] ? "preserve" : undefined,
  }
}

function matches(a: Receipt, b: Receipt) {
  return a.sessions === b.sessions && a.messages === b.messages && a.attachments === b.attachments && a.digest === b.digest
    && a.legacyBranches === b.legacyBranches && a.reconciled === b.reconciled
}

export async function moveWebHistory(request: Request, deps: MoveDependencies) {
  if (request.awaitSwitch && !deps.awaitSwitch) throw new MoveFailure("switch_unavailable")
  return deps.withSource(request.owner, async source => {
    if (ownerFingerprint(source) !== request.owner) throw new MoveFailure("owner_mismatch")
    if (!source.databases.length) throw new MoveFailure("missing_database")
    const { userId, organizationId, databases, stoppedAtMs } = source
    const input = { userId, organizationId, databases, stoppedAtMs, divergentHistory: request.divergentHistory }
    const initial = await deps.transfer({ ...input, mode: "inspect" })
    if (!hash.test(initial.digest) || (request.expectedDigest && request.expectedDigest !== initial.digest)) {
      throw new MoveFailure("source_changed")
    }
    await source.check()
    const { mode } = request
    if (mode === "inspect") return { ...initial, mode }
    const checked = { ...input, expectedDigest: initial.digest }
    let imported = 0
    if (mode === "copy") {
      await source.backup()
      await source.check()
      const result = await deps.transfer({ ...checked, mode })
      if (!matches(initial, result)) throw new MoveFailure("verification_failed")
      imported = result.imported
    }
    const verified = await deps.transfer({ ...checked, mode: "verify" })
    if (!matches(initial, verified) || verified.verified !== initial.sessions) throw new MoveFailure("verification_failed")
    await source.check()
    const receipt = { ...verified, imported, mode }
    if (request.awaitSwitch && deps.awaitSwitch) {
      await deps.awaitSwitch({ organizationId, userId }, receipt)
      await source.check()
    }
    return receipt
  })
}
