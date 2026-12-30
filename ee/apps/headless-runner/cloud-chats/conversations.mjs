const ownerPattern = /^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/
const sessionPattern = /^ses_[a-zA-Z0-9]{1,236}$/
const conversationPattern = /^conv_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function createConversationStore(storage, owner) {
  if (typeof owner !== "string" || !ownerPattern.test(owner)) throw new Error("Invalid Cloud chat owner.")
  const [organizationId, userId] = owner.split(":")
  const prefix = `cloud-chat:conversation:${owner}`
  const sessionKey = sessionId => `${prefix}:session:${sessionId}`
  const conversationKey = id => `${prefix}:id:${id}`

  async function ensure(sessionId) {
    if (typeof sessionId !== "string" || !sessionPattern.test(sessionId)) {
      throw Object.assign(new Error("A valid chat ID is required."), { status: 400 })
    }
    return await storage.transaction(async tx => {
      const key = sessionKey(sessionId)
      const existing = await tx.get(key)
      if (existing?.deleted) throw Object.assign(new Error("This chat was deleted."), { status: 404 })
      if (existing) return Object.freeze(existing)
      const id = `conv_${crypto.randomUUID()}`
      const reverse = conversationKey(id)
      if (await tx.get(reverse) !== undefined) throw new Error("Cloud conversation ID collision.")
      const conversation = Object.freeze({
        id,
        organizationId,
        createdBy: userId,
        projectId: null,
        runtimeHome: "workerd",
        nativeSessionId: sessionId,
        visibility: "private",
      })
      await tx.put(key, conversation)
      await tx.put(reverse, sessionId)
      return conversation
    })
  }

  async function lookup(id) {
    if (typeof id !== "string" || !conversationPattern.test(id)) return null
    const sessionId = await storage.get(conversationKey(id))
    if (sessionId === undefined) return null
    const conversation = await storage.get(sessionKey(sessionId))
    return conversation?.id === id ? Object.freeze(conversation) : null
  }

  async function find(sessionId) {
    if (typeof sessionId !== "string" || !sessionPattern.test(sessionId)) return null
    const conversation = await storage.get(sessionKey(sessionId))
    if (!conversation?.id || conversation.nativeSessionId !== sessionId || conversation.visibility !== "private" ||
      conversation.createdBy !== userId || conversation.organizationId !== organizationId) return null
    return await lookup(conversation.id)
  }

  async function reserved(sessionId) {
    return await storage.get(sessionKey(sessionId)) !== undefined
  }

  async function retire(sessionId) {
    await storage.transaction(async tx => {
      const key = sessionKey(sessionId)
      const conversation = await tx.get(key)
      if (conversation?.id) await tx.delete(conversationKey(conversation.id))
      await tx.put(key, { deleted: true })
    })
  }

  return { ensure, lookup, find, reserved, retire }
}
