import type { RunnerSessionSettings } from "@openwork-ee/headless-protocol"
import type { resolveSandboxLink } from "./resolver.js"

export type SandboxLinkResolver = typeof resolveSandboxLink

type SandboxSessionFields = Pick<RunnerSessionSettings, "differentlyOrganizationId" | "differentlyUserId">

export async function sandboxSessionFields(
  organizationId: string,
  userId?: string,
  resolve?: SandboxLinkResolver,
): Promise<SandboxSessionFields> {
  const resolver = resolve ?? (await import("./resolver.js")).resolveSandboxLink
  const decision = await resolver(organizationId, "agent_computer")
  if (decision.backend !== "differently" || !decision.enabled) return {}
  return { differentlyOrganizationId: organizationId, ...(userId ? { differentlyUserId: userId } : {}) }
}
