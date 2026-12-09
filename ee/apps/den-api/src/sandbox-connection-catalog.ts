import { eq } from "@openwork-ee/den-db/drizzle"
import { SandboxOrganizationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "./db.js"
import { sandboxConnectorUrls } from "./sandbox-organizations.js"
import { sandboxToolCatalog, type SandboxCatalogTool } from "./sandbox-tool-catalog.js"
import { sandboxSlackAddresses } from "./slack-assistant/sandbox-api.js"

export async function sandboxConnectionToolCatalog(input: {
  organizationId: string
  externalKey: string | null
  url: string | null
}): Promise<readonly SandboxCatalogTool[] | null> {
  if (!input.externalKey?.startsWith("sandbox-") || !input.url || !isDenTypeId("organization", input.organizationId)) return null
  const appKey = input.externalKey.slice("sandbox-".length)
  const catalog = sandboxToolCatalog(appKey)
  if (!catalog) return null

  const [row] = await db.$primary
    .select({ connectorBaseUrl: SandboxOrganizationTable.connectorBaseUrl })
    .from(SandboxOrganizationTable)
    .where(eq(SandboxOrganizationTable.organizationId, input.organizationId))
    .limit(1)
  if (!row?.connectorBaseUrl || !URL.canParse(row.connectorBaseUrl)) return null
  const base = new URL(row.connectorBaseUrl)
  if (base.search || base.hash) return null

  const expectedUrl = appKey === "slack"
    ? sandboxSlackAddresses(row.connectorBaseUrl).mcpUrl
    : sandboxConnectorUrls(row.connectorBaseUrl).find((app) => app.key === appKey)?.url
  return expectedUrl === input.url ? catalog : null
}
