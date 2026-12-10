import { APIError } from "better-auth/api"
import { decodeJwt } from "jose"
import { env } from "../env.js"
import { getDenAuthIssuer } from "../mcp/jwt-policy.js"
import { isPoppyAssertionValid } from "./client-assertion.js"
import { isPoppyClientId } from "./client-profile.js"

const credentialEndpoints = new Set(["/oauth2/token", "/oauth2/revoke", "/oauth2/introspect"])

function unverifiedClaims(assertion: unknown) {
  if (typeof assertion !== "string") return undefined
  try {
    return decodeJwt(assertion)
  } catch {
    return undefined
  }
}

export async function assertPoppyClientAuthentication(ctx: { path: string; body?: Record<string, unknown>; request?: Request }) {
  if (!env.poppy.clientIds.length || !credentialEndpoints.has(ctx.path) || !ctx.body) return
  // The provider reads non-empty form values from the wire, not just Better Call's last-value-wins body.
  const form = ctx.request?.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")
    ? new URLSearchParams(await ctx.request.clone().text()) : undefined
  const parameter = (key: string) => form ? form.getAll(key).find((value) => value !== "") : ctx.body?.[key]
  const client_id = parameter("client_id")
  const client_assertion = parameter("client_assertion")
  const client_assertion_type = parameter("client_assertion_type")
  const claims = unverifiedClaims(client_assertion)
  const clientId = [client_id, claims?.sub, claims?.iss].find(isPoppyClientId)
  if (!clientId) return
  // Unverified claims select stricter checks only. The provider must still authenticate the client.
  if (!claims || (client_id !== undefined && client_id !== clientId)
    || !isPoppyAssertionValid(claims, client_assertion_type, clientId, getDenAuthIssuer(env.betterAuthUrl))) {
    throw new APIError("BAD_REQUEST", { error: "invalid_client", error_description: "A valid issuer-addressed client assertion is required." })
  }
}
