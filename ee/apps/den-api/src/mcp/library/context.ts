import type { DenTypeId } from "@openwork-ee/utils/typeid"
import type { McpAuditPrincipal } from "../../audit/mcp-service-audit.js"
import type { PluginArchActorContext } from "../../routes/org/plugin-system/access.js"
import type { InternalApp } from "../catalog.js"
import type { McpMemberIdentity } from "../external-capabilities.js"

export type LibraryToolContext = Readonly<{
  organizationId: DenTypeId<"organization">
  userId: DenTypeId<"user">
  member: McpMemberIdentity
  app: InternalApp
  env: unknown
  audit: McpAuditPrincipal
  loadActor: () => Promise<PluginArchActorContext | null>
}>
