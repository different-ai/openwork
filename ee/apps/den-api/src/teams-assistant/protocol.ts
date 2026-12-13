import { createHash } from "node:crypto"

export type TeamsTurn = {
  id: string
  tenantId: string
  aadId: string
  conversationId: string
  serviceUrl: string
  rootId: string
  text: string
  personal: boolean
  boundMemberId?: string
  action?: { kind: "stop" | "approve" | "deny"; turnId: string }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function record(value: unknown) {
  return isRecord(value) ? value : undefined
}

function nonBlank(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

function parseAction(raw: unknown): TeamsTurn["action"] {
  const value = record(raw)
  const kind = value?.kind
  const turnId = nonBlank(value?.turnId)
  return turnId && (kind === "stop" || kind === "approve" || kind === "deny") ? { kind, turnId } : undefined
}

export function parseTeamsActivity(raw: unknown, config: { appId: string; tenantId: string }): TeamsTurn | null {
  const activity = record(raw)
  if (!activity || (activity.type !== "message" && activity.type !== "invoke")) return null
  if (activity.channelId !== "msteams") return null

  const botId = `28:${config.appId}`
  const sender = record(activity.from)
  const senderId = nonBlank(sender?.id)
  const aadId = nonBlank(sender?.aadObjectId)
  if (record(activity.recipient)?.id !== botId || !senderId || senderId.startsWith("28:") || sender?.role === "bot" || !aadId) {
    return null
  }

  const conversation = record(activity.conversation)
  const channelDataTenant = record(record(activity.channelData)?.tenant)?.id
  const conversationTenant = conversation?.tenantId
  const tenantId = nonBlank(channelDataTenant ?? conversationTenant)
  if (
    !tenantId || tenantId !== config.tenantId ||
    (channelDataTenant !== undefined && channelDataTenant !== tenantId) ||
    (conversationTenant !== undefined && conversationTenant !== tenantId)
  ) {
    return null
  }

  const personal = conversation?.conversationType === "personal"
  if (!personal && conversation?.conversationType !== "channel" && conversation?.conversationType !== "groupChat") {
    return null
  }

  const id = nonBlank(activity.id)
  const conversationId = nonBlank(conversation?.id)
  const serviceUrl = nonBlank(activity.serviceUrl)
  if (!id || !conversationId || !serviceUrl) return null

  const action = parseAction(activity.value)
  if (activity.type === "invoke" && !action) return null

  let text = typeof activity.text === "string" ? activity.text : ""
  let mentionedBot = false
  if (Array.isArray(activity.entities)) {
    for (const rawEntity of activity.entities) {
      const entity = record(rawEntity)
      if (entity?.type !== "mention" || record(entity.mentioned)?.id !== botId) continue
      mentionedBot = true
      const mention = nonBlank(entity.text)
      if (mention) text = text.replaceAll(mention, "")
    }
  }
  text = text.trim()
  if (!action && ((!personal && !mentionedBot) || !text)) return null

  return {
    id,
    tenantId,
    aadId,
    conversationId,
    serviceUrl,
    rootId: personal ? "personal" : nonBlank(activity.replyToId) ?? id,
    text,
    personal,
    ...(action ? { action } : {}),
  }
}

export function teamsThreadKey(turn: TeamsTurn): string {
  return createHash("sha256")
    .update(JSON.stringify([turn.tenantId, turn.aadId, turn.conversationId, turn.rootId]))
    .digest("hex")
}
