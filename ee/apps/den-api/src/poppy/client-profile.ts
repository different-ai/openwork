import { env } from "../env.js"

const admittedClientIds: ReadonlySet<string> = new Set(env.poppy.clientIds)

export function isPoppyClientId(clientId: unknown): clientId is string {
  return typeof clientId === "string" && admittedClientIds.has(clientId)
}
