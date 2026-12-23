export function isConnectorDiscovery(tool) {
  return tool.target === "connector" && tool.effect === "read" && tool.name === "cloud_connector_search"
}

export async function assertConnectorApproval(ctx, assertion, signal) {
  const controller = new AbortController()
  const events = ctx.event.subscribe({ types: ["permission.asked", "permission.replied"],
    signal: AbortSignal.any([signal, controller.signal]) })
  const approvalRef = crypto.randomUUID()
  const listen = async () => {
    let requestId
    for await (const { type, data } of events) {
      if (data?.sessionID !== assertion.sessionID) continue
      if (type === "permission.asked" && data.action === assertion.action &&
          data.metadata?.connectorApprovalRef === approvalRef &&
          typeof data.id === "string" && data.id.startsWith("per")) requestId = data.id
      if (type === "permission.replied" && requestId && data.requestID === requestId) {
        return data.reply === "once" ? { requestId, approvedAt: new Date().toISOString(), detail: assertion.metadata.description } : null
      }
    }
    return null
  }
  const observed = listen().catch(() => null)
  try {
    await ctx.permission.assert({ ...assertion, metadata: { ...assertion.metadata, connectorApprovalRef: approvalRef } })
    const timer = setTimeout(() => controller.abort(), 1_000)
    try {
      return await observed
    } finally {
      clearTimeout(timer)
    }
  } finally {
    controller.abort()
  }
}
