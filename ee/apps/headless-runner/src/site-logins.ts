import { z } from "zod"
import type { SiteLoginFailure, SiteLoginSource } from "@openwork-ee/headless-computer"
import type { TurnCredentials } from "./types.js"

const meta = z.strictObject({ name: z.string(), username: z.string(), version: z.number().int() })
const listReply = z.strictObject({ logins: z.array(meta.extend({ origin: z.string(), usable: z.boolean() })) })
const releaseReply = z.strictObject({
  sealed: z.string().regex(/^[A-Za-z0-9_-]+$/).nullable(),
  logins: z.array(meta.extend({ label: z.string() })),
  waiting: z.array(meta.pick({ name: true })),
})
const refusal = z.object({ error: z.string() })

function refused(status: number, body: unknown): SiteLoginFailure {
  const code = refusal.safeParse(body).data?.error
  if (status === 400 && code === "invalid_request") return { ok: false, code, status }
  if (status === 401 && code === "unauthorized") return { ok: false, code, status }
  if (status === 403 && (code === "token_invalid" || code === "read_only" || code === "agent_unavailable")) return { ok: false, code, status }
  if (status === 404 && (code === "not_found" || code === "feature_disabled")) return { ok: false, code, status }
  return { ok: false, code: "den_http_error", status }
}

type DenConfig = { denApiUrl: string; callbackToken: string }
export type SiteLoginClient = (mcpToken: string) => SiteLoginSource

export function denSiteLoginsClient(config: DenConfig | undefined, send: typeof fetch = (url, init) => fetch(url, init)): SiteLoginClient | undefined {
  if (!config) return undefined
  const { denApiUrl, callbackToken } = config
  async function post<T extends object>(route: "list" | "release", body: object, schema: z.ZodType<T>, timeoutMs: number): Promise<({ ok: true } & T) | SiteLoginFailure> {
    let response: Response
    try {
      response = await send(new URL(`/v1/headless/site-logins/${route}`, denApiUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${callbackToken}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      return { ok: false, code: "den_unreachable" }
    }
    const payload: unknown = await response.json().catch(() => null)
    if (response.status !== 200) return refused(response.status, payload)
    const parsed = schema.safeParse(payload)
    return parsed.success ? { ok: true, ...parsed.data } : { ok: false, code: "invalid_response", status: 200 }
  }
  return mcpToken => ({
    list: () => post("list", { mcpToken }, listReply, 2_000),
    release: ({ sessionId, origin, publicKey }) => post("release", { mcpToken, sessionId, origin, publicKey }, releaseReply, 5_000),
  })
}

export function turnSiteLogins(client: SiteLoginClient | undefined, credentials: TurnCredentials) {
  return credentials.mcpToken && credentials.readOnly !== true ? client?.(credentials.mcpToken) : undefined
}
