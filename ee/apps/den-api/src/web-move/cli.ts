import { setTimeout as delay } from "node:timers/promises"
import { db } from "../db.js"
import { getOrganizationFeatures } from "../features.js"
import { chatCellEngineRequest } from "../remote-sessions/chat-cell.js"
import { transferWebHistory, WebHistoryError } from "../web-history/index.js"
import { MoveFailure, moveWebHistory, parseMove, type MoveDependencies } from "./move.js"
import { withWebComputer } from "./source.js"

function report(result: object) {
  return new Promise<void>(resolve => process.stdout.write(`WEB_MOVE ${JSON.stringify(result)}\n`, () => resolve()))
}

// The normal admin operation records the acting admin and preserves overrides.
// This job never grants access. Keep the computer reserved during that handoff.
const awaitSwitch: NonNullable<MoveDependencies["awaitSwitch"]> = async (actor, receipt) => {
  const enabled = async () => (await getOrganizationFeatures(actor.organizationId, {
    userId: actor.userId, database: db.$primary,
  })).cloudChats
  if (await enabled()) throw new MoveFailure("already_enabled")
  const response = await chatCellEngineRequest(actor, { method: "GET", path: "/api/session", search: "?parentID=null&archived=false&limit=1" })
  await response.body?.cancel()
  if (!response.ok) throw new MoveFailure("destination_unavailable")
  const deadline = Date.now() + 180_000
  await report({ status: "verified_awaiting_member_switch", deadline, ...receipt })
  while (Date.now() < deadline) {
    await delay(3_000)
    if (await enabled()) return
  }
  throw new MoveFailure("switch_timeout")
}

try {
  const request = parseMove(process.argv.slice(2))
  const result = await moveWebHistory(request, { transfer: transferWebHistory, withSource: withWebComputer, awaitSwitch })
  await report({ status: "complete", ...result })
  process.exit(0)
} catch (error) {
  const reason = error instanceof WebHistoryError ? error.code : error instanceof MoveFailure ? error.message : "move_failed"
  await report({ status: "failed", reason })
  process.exit(1)
}
