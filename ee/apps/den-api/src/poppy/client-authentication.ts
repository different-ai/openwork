import { APIError } from "better-auth/api"
import { decodeBasicCredentials } from "better-auth/oauth2"
import { decodeJwt } from "jose"
import { env } from "../env.js"
import { getDenAuthIssuer } from "../mcp/jwt-policy.js"
import { isPoppyAssertionValid } from "./client-assertion.js"
import { isPoppyClientId } from "./client-profile.js"

const credentialEndpoints = new Set(["/oauth2/token", "/oauth2/revoke", "/oauth2/introspect"])
const credentialFields = ["client_id", "client_assertion", "client_assertion_type"] as const

function unverifiedClaims(assertion: unknown) {
  if (typeof assertion !== "string") return undefined
  try {
    return decodeJwt(assertion)
  } catch {
    return undefined
  }
}

function basicClientId(header: string | null | undefined) {
  if (!header || !/^Basic +/i.test(header)) return undefined
  try {
    return decodeBasicCredentials(header).clientId
  } catch {
    return undefined
  }
}

function invalidClient() {
  return new APIError("BAD_REQUEST", { error: "invalid_client", error_description: "A valid issuer-addressed client assertion is required." })
}

export async function assertPoppyClientAuthentication(ctx: { path: string; body?: Record<string, unknown>; request?: Request; headers?: Headers }) {
  if (!env.poppy.clientIds.length || !credentialEndpoints.has(ctx.path)) return
  if (isPoppyClientId(basicClientId((ctx.request?.headers ?? ctx.headers)?.get("authorization")))) throw invalidClient()
  const body = ctx.body ?? {}
  const form = ctx.request?.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")
    ? new URLSearchParams(await ctx.request.clone().text()) : undefined

  const ambiguous = credentialFields.some((key) => {
    const parsed = body[key]
    const wire = form?.getAll(key)
    return (parsed !== undefined && typeof parsed !== "string") || (wire !== undefined && (wire.length > 1 || wire[0] !== parsed))
  })
  if (ambiguous) {
    const supplied = (key: string): unknown[] => [...(form?.getAll(key) ?? []), ...(Array.isArray(body[key]) ? body[key] : [body[key]])]
    if (supplied("client_id").some(isPoppyClientId) || supplied("client_assertion").some((value) => {
      const claims = unverifiedClaims(value)
      return isPoppyClientId(claims?.iss) || isPoppyClientId(claims?.sub)
    })) throw new APIError("BAD_REQUEST", { error: "invalid_request", error_description: "Client credential parameters must each be a single string." })
    return
  }

  const { client_id, client_assertion, client_assertion_type } = body
  const claims = unverifiedClaims(client_assertion)
  const clientId = [client_id, claims?.sub, claims?.iss].find(isPoppyClientId)
  if (!clientId) return
  if (!claims || (client_id !== undefined && client_id !== clientId)
    || !isPoppyAssertionValid(claims, client_assertion_type, clientId, getDenAuthIssuer(env.betterAuthUrl))) throw invalidClient()
}
