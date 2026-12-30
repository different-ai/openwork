const sessionPattern = /^ses_[a-zA-Z0-9]{1,236}$/

const catalogs = new Map([
  ["/api/agent", "agents"],
  ["/api/command", "catalog"],
  ["/api/skill", "catalog"],
  ["/api/form", "catalog"],
  ["/api/shell", "empty"],
  ["/api/event", "event"],
])

export function memberSessionAccess(path, method) {
  const match = /^\/api\/session\/([^/]+)(.*)$/.exec(path)
  if (!match || !sessionPattern.test(match[1])) return null
  const [, sessionId, suffix] = match
  const child = (method === "GET" && (suffix === "" || /^\/message(?:\/[a-zA-Z0-9_-]{1,240})?$/.test(suffix))) ||
    (method === "POST" && suffix === "/interrupt")
  const permission = (method === "GET" && suffix === "/permission") ||
    (method === "POST" && /^\/permission\/[a-zA-Z0-9_-]{1,240}\/reply$/.test(suffix))
  return { sessionId, child, permission }
}

export function nativeRouteFor(path, method) {
  if (typeof path !== "string") return null
  if (method === "GET") {
    const kind = catalogs.get(path)
    if (kind) return { kind }
    if (path === "/api/experimental/job") return { kind: "catalog", query: ["status", "sessionID"] }
    if (path === "/api/permission" || path === "/api/permission/request") return { kind: "permissionList" }
    return null
  }

  const session = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(path)
  if (!session || !sessionPattern.test(session[1])) return null
  const [, sessionId, suffix = ""] = session

  if (method === "PATCH" && suffix === "") return { kind: "update", sessionId, fields: ["title", "archived"] }
  if (method === "DELETE" && suffix === "") return { kind: "delete", sessionId }
  if (method === "POST" && suffix === "/side-chat") return { kind: "sideCreate", sessionId, fields: ["title", "owned"] }
  if (method === "PATCH" && suffix === "/side-chat") return { kind: "sideOwnership", sessionId, fields: ["parentID", "owned"] }
  if (method === "POST" && suffix === "/fork") return { kind: "fork", sessionId, fields: ["before"] }
  if (method === "POST" && suffix === "/revert/stage") return { kind: "revertStage", sessionId, fields: ["messageID", "files"] }
  if (method === "DELETE" && suffix === "/revert") return { kind: "revertClear", sessionId }
  return null
}
