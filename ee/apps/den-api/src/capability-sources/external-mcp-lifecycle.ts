import type { DenTypeId } from "@openwork-ee/utils/typeid"

const EXTERNAL_MCP_LIFECYCLE_TIMEOUT_MS = 45_000
export const EXTERNAL_MCP_TOOL_CALL_TIMEOUT_MS = 120_000
export const EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS = 150_000

export type ExternalMcpLifecycleDeadline = {
  expiresAt: number
  signal: AbortSignal
  abort: (reason?: unknown) => void
}

export function createExternalMcpLifecycleDeadline(
  timeoutMs = EXTERNAL_MCP_LIFECYCLE_TIMEOUT_MS,
): ExternalMcpLifecycleDeadline {
  const controller = new AbortController()
  return {
    expiresAt: Date.now() + Math.max(1, timeoutMs),
    signal: controller.signal,
    abort: (reason?: unknown) => controller.abort(reason),
  }
}

export type ExternalMcpMemberContext = {
  orgMembershipId: DenTypeId<"member">
}

export type ExternalMcpConnectResult =
  | { status: "connected" }
  | { status: "needs_auth"; authorizeUrl: string }
