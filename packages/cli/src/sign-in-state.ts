import { authHeaders, rawRequest, type RawResponse } from "./api.ts"
import type { Session } from "./config.ts"
import type { Io } from "./io.ts"
import { field, isRecord, optionalText } from "./json.ts"

const ADMIN_REAUTH_MINUTES = [15, 60, 240, 480, 1440, 0]
const DEFAULT_ADMIN_REAUTH_MINUTES = 15

export const SIGN_IN_AGAIN = "Run `openwork auth login --force`, or if no one is at the terminal, run `openwork auth login --start --force` and then `openwork auth login --poll <device-code>`."
export const STALE_SIGN_IN_HINT = `Changes will ask you to sign in again. ${SIGN_IN_AGAIN}`

export type SignInState = {
  at: string | null
  windowMinutes: number | null
  state: "ready" | "needs_sign_in" | "not_required" | "unknown"
}

function parseMetadata(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed
  } catch {
    return null
  }
}

export async function signInState(io: Io, session: Session, me: Pick<RawResponse, "body" | "headers">): Promise<SignInState> {
  if (session.auth.kind === "apiKey") return { at: null, windowMinutes: null, state: "not_required" }

  const createdAt = Date.parse(optionalText(field(me.body, "session"), "createdAt") ?? "")
  const at = Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : null
  const org = await rawRequest(io, session.baseUrl, "/v1/org", { headers: authHeaders(session) }).catch(() => null)
  const organization = field(org?.body, "organization")
  const orgId = optionalText(organization, "id")
  if (org?.status !== 200 || !isRecord(organization) || !orgId || (session.orgId && orgId !== session.orgId)) {
    return { at, windowMinutes: null, state: "unknown" }
  }

  const minutes = field(parseMetadata(field(organization, "metadata")), "adminReauthMinutes")
  const windowMinutes = typeof minutes === "number" && ADMIN_REAUTH_MINUTES.includes(minutes) ? minutes : DEFAULT_ADMIN_REAUTH_MINUTES
  if (windowMinutes === 0) return { at, windowMinutes, state: "not_required" }
  if (at === null) return { at, windowMinutes, state: "unknown" }

  const date = Date.parse(org.headers.get("date") ?? "")
  const meDate = Date.parse(me.headers.get("date") ?? "")
  const serverDate = Number.isFinite(date) ? date : meDate
  const hasServerDate = Number.isFinite(serverDate)
  const ageMs = (hasServerDate ? serverDate : Date.now()) - createdAt
  const wholeSecondToleranceMs = hasServerDate ? 999 : 0
  const fresh = ageMs >= -wholeSecondToleranceMs && ageMs <= windowMinutes * 60_000
  return { at, windowMinutes, state: fresh ? "ready" : "needs_sign_in" }
}

export function signInLine(signIn: SignInState): string {
  switch (signIn.state) {
    case "ready": return `Sign-in: Recent enough to make changes (the organization asks again after ${signIn.windowMinutes} minutes).`
    case "needs_sign_in": return `Sign-in: ${STALE_SIGN_IN_HINT}`
    case "not_required": return "Sign-in: No new sign-in required to make changes."
    case "unknown": return "Sign-in: Could not tell if changes will ask you to sign in again."
  }
}
