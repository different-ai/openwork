import { rootPermission } from "./delegation.mjs"
import { memberSessionAccess } from "./native-routes.mjs"

export async function delegatedRoute(cell, nativeData, url, method, member, knownSessionRoute) {
  const { delegation, host } = cell
  const route = memberSessionAccess(url.pathname, method)
  if (member && method === "GET" && url.pathname === "/api/session") {
    const parentID = url.searchParams.get("parentID")
    if (parentID === null) url.searchParams.set("parentID", "null")
    else if (parentID !== "null" && !await delegation.rootOf(parentID).catch(() => null)) return null
  }
  if (route && knownSessionRoute && (member || route.permission)) {
    const session = await nativeData(host, `/api/session/${route.sessionId}`, "record", true)
    if (session?.id !== route.sessionId || (session.parentID != null &&
      (!route.child || !await delegation.rootOf(route.sessionId).catch(() => null)))) return null
  }
  return route ?? {}
}

export async function permissionPath(cell, nativeData, path, rootID) {
  const requestID = /\/permission\/([^/]+)\/reply$/.exec(path)?.[1]
  const pending = await delegationPermissions(cell, nativeData, rootID)
  const permission = pending.find(item => item.id === requestID)
  return permission ? `/api/session/${permission.sessionID}/permission/${requestID}/reply` : null
}

export async function interruptDelegation(cell, sessionId, forward, nativeData, nativeRequest) {
  const { host, delegation, runs } = cell
  const stopped = await delegation.stop(sessionId)
  const children = stopped.filter(id => id !== sessionId)
  const [response] = await Promise.all([forward(), ...children.map(async id => {
    const child = await host.fetch(nativeRequest(`/api/session/${id}/interrupt`, "POST"))
    await child.body?.cancel()
    if (!child.ok) throw new Error("Could not stop a delegated task.")
  })])
  if (stopped.length) {
    const rootID = await delegation.rootOf(sessionId)
    await clearChildPermissions(cell, rootID, new Set(stopped), nativeData, nativeRequest)
  }
  if (!response.ok || !children.length || stopped.includes(sessionId)) return response
  const run = await runs.active(sessionId)
  if (run) await runs.transition(sessionId, run.messageId, "cancelled")
  await response.body?.cancel()
  return Response.json({ interrupted: true })
}

export async function delegationPermissions({ host, delegation }, nativeData, rootID, present = false) {
  const requests = await nativeData(host, "/api/permission/request", "list")
  const roots = new Map()
  const items = await Promise.all(requests.map(async permission => {
    const id = permission?.sessionID
    if (typeof id !== "string") return null
    if (!roots.has(id)) roots.set(id, delegation.rootOf(id).catch(() => null))
    const owner = await roots.get(id)
    return owner && (!rootID || rootID === owner) ? (present ? rootPermission(permission, owner) : permission) : null
  }))
  return items.filter(Boolean)
}

export async function rootPermissionResponse(cell, nativeData, rootID) {
  return Response.json({ data: await delegationPermissions(cell, nativeData, rootID, true) })
}

async function clearChildPermissions(cell, rootID, stopped, nativeData, nativeRequest) {
  const pending = await delegationPermissions(cell, nativeData, rootID)
  await Promise.all(pending.map(async permission => {
    const childID = permission.sessionID === rootID ? permission.metadata?.openworkChildSessionID : permission.sessionID
    if (!stopped.has(childID) || !/^per_[a-zA-Z0-9]{1,236}$/.test(permission.id ?? "")) return
    const path = `/api/session/${permission.sessionID}/permission/${permission.id}/reply`
    const response = await cell.host.fetch(nativeRequest(path, "POST", "", { decision: "reject" }))
    await response.body?.cancel()
    if (!response.ok && response.status !== 404) throw new Error("Could not clear a stopped task's approval.")
  }))
}
