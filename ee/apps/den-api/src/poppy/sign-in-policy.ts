import { decodeJwt } from "jose"
import { env } from "../env.js"
import { DEN_MCP_REQUESTED_SCOPES } from "../mcp/scopes.js"
import { isPoppyClientId } from "./client-profile.js"

export async function normalizeRefreshGrantError(request: Request, response: Response) {
  if (!env.poppy.clientIds.length || response.status !== 400 || !request.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")) return response
  const error = await response.clone().json().catch(() => null)
  if (error?.error !== "invalid_token" || error.error_description !== "refresh token not found") return response
  const body = new URLSearchParams(await request.clone().text())
  if (body.get("grant_type") !== "refresh_token" || !body.get("client_assertion") || !isPoppySignInGrant(body)) return response
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.set("cache-control", "no-store")
  headers.set("pragma", "no-cache")
  return Response.json({ ...error, error: "invalid_grant" }, { status: response.status, headers })
}

export function personalAgentSignInScopes(clientId: string) {
  return isPoppyClientId(clientId) ? DEN_MCP_REQUESTED_SCOPES : undefined
}

export function isPersonalAgentClient(client: { clientId: string }) {
  return isPoppyClientId(client.clientId)
}

export function isPoppySignInGrant(body: URLSearchParams) {
  if (!env.poppy.clientIds.length) return false
  const grants = body.getAll("grant_type")
  if (grants.length !== 1 || (grants[0] !== "authorization_code" && grants[0] !== "refresh_token")) return false
  if (body.has("client_id")) return isPoppyClientId(body.get("client_id"))
  const assertion = body.get("client_assertion")
  if (!assertion) return false
  try {
    const { iss, sub } = decodeJwt(assertion)
    return iss === sub && isPoppyClientId(sub)
  } catch {
    return false
  }
}
