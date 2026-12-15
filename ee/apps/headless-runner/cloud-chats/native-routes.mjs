const sessionPattern = /^ses_[a-zA-Z0-9]{1,236}$/

const catalogs = new Map([
  ["/api/agent", "agents"],
  ["/api/command", "catalog"],
  ["/api/skill", "catalog"],
  ["/api/form", "catalog"],
  ["/api/shell", "empty"],
  ["/api/event", "event"],
])

export function nativeRouteFor(path, method) {
  if (typeof path !== "string") return null
  if (method === "GET") {
    const kind = catalogs.get(path)
    if (kind) return { kind }
    if (path === "/api/experimental/job") return { kind: "catalog", query: ["status", "sessionID"] }
    return null
  }

  const session = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(path)
  if (!session || !sessionPattern.test(session[1])) return null
  const [, sessionId, suffix = ""] = session

  if (method === "PATCH" && suffix === "") return { kind: "update", sessionId, fields: ["title", "archived"] }
  if (method === "POST" && suffix === "/fork") return { kind: "fork", sessionId, fields: ["before"] }
  if (method === "POST" && suffix === "/revert/stage") return { kind: "revertStage", sessionId, fields: ["messageID", "files"] }
  if (method === "DELETE" && suffix === "/revert") return { kind: "revertClear", sessionId }
  return null
}
