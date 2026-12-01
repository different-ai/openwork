import { INTEGRATION_ID, readCredentialMetadata } from "../auth.ts"
import { DenAuthError, denRequest, type DenSession, type Fetch } from "../den.ts"
import type { PluginContext, RpcCallContext } from "../opencode.ts"
import { GRAPH_RPC, type GraphAvailability, type GraphSnapshotResult, type GraphStatusResult } from "./contract.ts"
import { GRAPH_FEATURE, graphEnabled, loadOrgGraph, readOrg } from "./data.ts"

const STATUS_TTL_MS = 60_000
const FAILED = "OpenWork could not load your organization. Try again in a moment."

export async function registerOrgGraph(
  ctx: PluginContext,
  input: { readonly fetch: Fetch; readonly apiBaseUrl: () => string; readonly now: () => number },
): Promise<() => Promise<void>> {
  if (typeof ctx.rpc?.register !== "function") return async () => {}

  const closed = new AbortController()
  let known: { readonly identity: string; readonly at: number; readonly status: GraphAvailability } | null = null

  const session = async (): Promise<DenSession | null> => {
    const connection = await ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined)
    const value = connection ? await ctx.integration.connection.resolve(connection).catch(() => undefined) : undefined
    if (!value || value.type !== "oauth") return null
    const metadata = readCredentialMetadata(value, input.apiBaseUrl())
    return { apiBaseUrl: metadata.apiBaseUrl, token: value.access, orgId: metadata.orgId }
  }
  const identityOf = (current: DenSession) => `${current.apiBaseUrl}\n${current.orgId ?? ""}\n${current.token}`
  const signalFor = (context?: RpcCallContext) => (context?.signal ? AbortSignal.any([context.signal, closed.signal]) : closed.signal)
  const remember = (current: DenSession, status: GraphAvailability) => {
    known = { identity: identityOf(current), at: input.now(), status }
  }
  const reported = new Set<string>()
  const reportUse = (current: DenSession) => {
    const identity = identityOf(current)
    if (reported.has(identity)) return
    reported.add(identity)
    void denRequest(input.fetch, current, "/v1/org/feature-usage", { method: "POST", body: { features: [GRAPH_FEATURE] }, signal: closed.signal }).catch(() => {})
  }

  const registration = await ctx.rpc.register(GRAPH_RPC, {
    status: async (_input, context): Promise<GraphStatusResult> => {
      const current = await session()
      if (!current) return { status: "signed_out" }
      if (known && known.identity === identityOf(current) && input.now() - known.at < STATUS_TTL_MS) return { status: known.status }
      try {
        const status = graphEnabled(await readOrg(input.fetch, current, signalFor(context))) ? "ready" : "off"
        remember(current, status)
        return { status }
      } catch (error) {
        return { status: error instanceof DenAuthError ? "signed_out" : "error" }
      }
    },
    snapshot: async (_input, context): Promise<GraphSnapshotResult> => {
      const current = await session()
      if (!current) return { status: "signed_out" }
      try {
        const loaded = await loadOrgGraph(input.fetch, current, signalFor(context))
        remember(current, loaded.enabled ? "ready" : "off")
        if (!loaded.enabled || !loaded.snapshot) return { status: "off" }
        reportUse(current)
        return { status: "ready", snapshot: loaded.snapshot, partial: loaded.partial }
      } catch (error) {
        if (error instanceof DenAuthError) return { status: "signed_out" }
        return { status: "error", message: FAILED }
      }
    },
  }).catch(() => null)

  return async () => {
    closed.abort()
    await registration?.dispose().catch(() => {})
  }
}
