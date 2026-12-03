import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { cloudCodingPushApprovalListSchema, cloudCodingPushApprovalSchema, cloudCodingPushDecisionInputSchema } from "@openwork/types/den/cloud-coding"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { auditChangeCapture } from "../../audit/request-capture.js"
import { cloudCodingApprovalView, getCloudCodingApproval, listCloudCodingApprovals } from "../../cloud-coding/gateway/approvals.js"
import { decideAndSyncCloudCodingApproval } from "../../cloud-coding/gateway/service.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, userSessionRoute } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import type { OrgRouteVariables } from "./shared.js"

const root = "/v1/cloud-coding/approvals"
const errorSchema = z.object({ error: z.string(), message: z.string() })
const notFound = { error: "approval_not_found", message: "This push approval could not be found." }

const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}

const approvalParams = z.object({ approvalId: z.string() })

function docs(operationId: string, summary: string, description: string, schema: z.ZodType, sessionOnly = false) {
  return describeRoute({ "x-mcp": !sessionOnly, operationId, tags: ["Organizations"], summary, description, ...(sessionOnly ? { "x-mcp-reason": "browser_session_only", security: [{ bearerAuth: [] }] } : {}), responses: {
    200: jsonResponse(summary, schema), 400: jsonResponse("Check the information you entered.", invalidRequestSchema),
    401: jsonResponse("Sign in to continue.", unauthorizedSchema), 403: jsonResponse("You do not have permission.", forbiddenSchema),
    404: jsonResponse("The approval could not be found.", errorSchema), 409: jsonResponse("This approval is no longer pending.", errorSchema),
  } })
}

export function registerCloudCodingApprovalRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  const gate = requireFeature("cloudCoding")
  app.get(root, docs("listCloudCodingPushApprovals", "List your Cloud coding push approvals", "Returns your 20 most recent approvals, or all approvals waiting for your decision when status is pending. Optionally filter by agentId.", cloudCodingPushApprovalListSchema), noStore, orgMemberRoute(), gate,
    queryValidator(z.object({ status: z.literal("pending").optional(), agentId: z.string().trim().min(1).max(64).optional() })), async c => {
      const { organization, currentMember } = c.get("organizationContext")
      const { status, agentId } = c.req.valid("query")
      if (agentId !== undefined && !isDenTypeId("personalAgent", agentId)) {
        return c.json(cloudCodingPushApprovalListSchema.parse({ approvals: [] }))
      }
      const approvals = await listCloudCodingApprovals({ organizationId: organization.id, memberId: currentMember.id, ...(agentId ? { agentId } : {}) }, status)
      return c.json(cloudCodingPushApprovalListSchema.parse({ approvals }))
    })
  app.get(`${root}/:approvalId`, docs("getCloudCodingPushApproval", "Read your Cloud coding push approval", "Returns the current status of your approval and a link to the pull request after it opens.", cloudCodingPushApprovalSchema), noStore, orgMemberRoute(), gate, paramValidator(approvalParams), async c => {
    const { organization, currentMember } = c.get("organizationContext")
    const approval = await getCloudCodingApproval({ organizationId: organization.id, memberId: currentMember.id }, c.req.param("approvalId"))
    if (!approval) return c.json(notFound, 404)
    return c.json(await cloudCodingApprovalView(approval))
  })
  app.post(`${root}/:approvalId/decision`, docs("decideCloudCodingPushApproval", "Allow once or deny your Cloud coding push", "Decides a pending approval from your signed-in session. Allow once applies only to the commit shown in the approval.", cloudCodingPushApprovalSchema, true), noStore,
    userSessionRoute(), orgMemberRoute(), gate, paramValidator(approvalParams), jsonValidator(cloudCodingPushDecisionInputSchema), async c => {
      const { organization, currentMember } = c.get("organizationContext")
      const { decision } = c.req.valid("json")
      const approval = await decideAndSyncCloudCodingApproval({ organizationId: organization.id, memberId: currentMember.id }, c.req.param("approvalId"), decision, auditChangeCapture(c))
      if (!approval) return c.json(notFound, 404)
      if (approval === "not_pending") return c.json({ error: "approval_not_pending", message: "This push approval is no longer waiting for a decision." }, 409)
      return c.json(await cloudCodingApprovalView(approval))
    })
}
