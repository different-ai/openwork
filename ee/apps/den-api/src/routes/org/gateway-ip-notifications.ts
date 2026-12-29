import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { db } from "../../db.js"
import { requireCloudDeployment } from "../../features.js"
import { contactsSchema, encodeContacts, readContacts } from "../../gateway-ip-notifications.js"
import { jsonValidator, orgMemberRoute, requireOrgPermission } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { updateOrganizationMetadata } from "../../organization-metadata.js"
import type { OrgRouteVariables } from "./shared.js"

const path = "/v1/org/gateway-ip-notifications"
const describe = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)
const responses = {
  200: jsonResponse("Notification recipients.", contactsSchema),
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("Edit organization settings permission required.", forbiddenSchema),
  404: jsonResponse("Organization not found or not on OpenWork Cloud.", notFoundSchema),
}

export function registerGatewayIpNotifications<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(path, describe({
    tags: ["Organizations"], operationId: "getGatewayIpNotifications", "x-mcp": false,
    summary: "Get Gateway IP notification recipients",
    description: "Returns the administrator preference and additional addresses for Cloud Gateway network notices. Requires Edit organization settings.", responses,
  }), orgMemberRoute(), requireCloudDeployment("gatewayIpNotifications"), requireOrgPermission("organization.update"), async c => {
    c.header("Cache-Control", "no-store")
    const { id } = c.get("organizationContext").organization
    const [row] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable).where(eq(OrganizationTable.id, id)).limit(1)
    return c.json(readContacts(id, row.metadata))
  })
  app.put(path, describe({
    tags: ["Organizations"], operationId: "setGatewayIpNotifications", "x-mcp": false,
    summary: "Set Gateway IP notification recipients",
    description: "Replace the administrator preference and up to ten additional email addresses. Does not send email or invite members. Requires Edit organization settings.",
    responses: { ...responses, 400: jsonResponse("Invalid recipients.", invalidRequestSchema) },
  }), orgMemberRoute(), requireCloudDeployment("gatewayIpNotifications"), requireOrgPermission("organization.update"), jsonValidator(contactsSchema), async c => {
    c.header("Cache-Control", "no-store")
    const { id } = c.get("organizationContext").organization
    const value = c.req.valid("json")
    const gatewayIpContacts = encodeContacts(id, value)
    await updateOrganizationMetadata(id, current => ({ ...current, gatewayIpContacts }))
    return c.json(value)
  })
}
