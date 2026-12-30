import { SESSION_LINK_MAX_DEPTH, SESSION_LINK_METADATA_KEY, readSessionLink, sessionLinkMetadata } from "@openwork/types/session-link"

const sessionID = /^ses_[a-zA-Z0-9]{1,236}$/
const conflict = () => Response.json({ error: "side_chat_unavailable", message: "Refresh your chats and select the main chat again." }, { status: 409 })

function linkOf(session) {
  // Forks copy the source metadata but are independent chats.
  return session.fork ? null : readSessionLink(session.metadata?.[SESSION_LINK_METADATA_KEY])
}

async function canStartFrom(parent, read) {
  const seen = new Set()
  for (let depth = 0; depth < SESSION_LINK_MAX_DEPTH; depth++) {
    if (!parent || parent.parentID != null || parent.time?.archived != null || seen.has(parent.id)) return false
    seen.add(parent.id)
    const link = linkOf(parent)
    if (!link) return true
    if (!sessionID.test(link.parentID)) return false
    parent = await read(link.parentID)
  }
  return false
}

// The caller holds the target session lock. All reads are scoped to this member's cell.
export async function sideChatRequest({ kind, session, body, read, create, update, invalidBody }) {
  const { owned, title, parentID } = body
  if (kind === "sideCreate") {
    if ((owned !== undefined && typeof owned !== "boolean") ||
      (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 200))) throw invalidBody()
    if (!await canStartFrom(session, read)) return conflict()
    return create({
      id: `ses_${crypto.randomUUID().replaceAll("-", "")}`,
      ...(title?.trim() && title.trim() !== "New chat" ? { title: title.trim() } : {}),
      metadata: sessionLinkMetadata({ kind: "side", parentID: session.id, ...(owned ? { owned: true } : {}) }),
    })
  }
  if (typeof owned !== "boolean" || typeof parentID !== "string" || !sessionID.test(parentID)) throw invalidBody()
  const link = linkOf(session)
  if (link?.kind !== "side" || link.parentID !== parentID || session.id === parentID) return conflict()
  if (owned && !await canStartFrom(await read(parentID), read)) return conflict()
  return update({
    ...session.metadata,
    ...sessionLinkMetadata({ kind: "side", parentID, ...(owned ? { owned: true } : {}) }),
  })
}
