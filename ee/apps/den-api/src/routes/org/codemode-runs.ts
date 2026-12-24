import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { workflowRunPreviewSchema } from "@openwork/types/workflows"
import { listWorkflowRuns } from "../../workflow-runs.js"
import { workflowRunPreviews } from "../../workflows.js"
import { listTeamsForMember } from "../../orgs.js"
import { checkEntitlement } from "../../entitlements.js"
import { db } from "../../db.js"
import { requireCloudDeployment } from "../../features.js"
import { keysetCursorQuerySchema, nextCursorSchema } from "../../list-pagination.js"
import { listMemberToolActivity } from "../../tool-activity-history.js"
import { orgMemberRoute, queryValidator } from "../../middleware/index.js"
import { denTypeIdSchema, enterprisePlanRequiredSchema, invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import type { OrgRouteVariables } from "./shared.js"

const listWorkflowRunsQuerySchema = z.object({
  cursor: keysetCursorQuerySchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
})

const workflowRunSchema = z.object({
  id: denTypeIdSchema("workflowRun"),
  source: z.string(),
  status: z.enum(["succeeded", "failed"]),
  errorKind: z.string().nullable(),
  errorMessage: z.string().nullable(),
  toolCallCount: z.number().int(),
  toolCalls: z.array(z.object({ name: z.string() })).nullable(),
  durationMs: z.number().int(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  orgMembershipId: denTypeIdSchema("member").nullable(),
  workflow: workflowRunPreviewSchema.nullable(),
})

const workflowRunListResponseSchema = z.object({
  runs: z.array(workflowRunSchema),
  nextCursor: nextCursorSchema,
}).meta({ ref: "WorkflowRunListResponse" })

export function registerOrgWorkflowRunRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    "/v1/workflow-runs",
    describeRoute({
      tags: ["Workflow Runs"],
      ...{ "x-mcp": true },
      summary: "List Workflow runs",
      description: "Lists Workflow run receipts visible to the active organization member, newest first. "
        + "Pass nextCursor from the previous page as cursor to continue; nextCursor is null on the last page.",
      responses: {
        200: jsonResponse("Workflow runs returned successfully.", workflowRunListResponseSchema),
        400: jsonResponse("The Workflow run list query was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list Workflow runs.", unauthorizedSchema),
        402: jsonResponse("Workflow run analytics requires an Enterprise plan.", enterprisePlanRequiredSchema),
      },
    }),
    orgMemberRoute(),
    queryValidator(listWorkflowRunsQuerySchema),
    async (c) => {
      const context = c.get("organizationContext")
      const entitlement = checkEntitlement(context.organization.metadata, "analytics")
      if (!entitlement.ok) return c.json(entitlement.response, entitlement.status)
      const member = context.currentMember
      const query = c.req.valid("query")
      const { items: rows, nextCursor } = await listWorkflowRuns(db, {
        organizationId: context.organization.id,
        orgMembershipId: member.id,
        limit: query.limit,
        cursor: query.cursor,
      })
      const previews = await workflowRunPreviews({
        context: {
          organizationContext: context,
          memberTeams: await listTeamsForMember({ organizationId: context.organization.id, memberId: member.id }),
          session: c.get("session"),
        },
        runs: rows,
      })

      return c.json({
        runs: rows.map((row) => ({
          id: row.id,
          source: row.source,
          status: row.status,
          errorKind: row.error_kind,
          errorMessage: row.error_message,
          toolCallCount: row.tool_call_count,
          toolCalls: row.tool_calls,
          durationMs: row.duration_ms,
          startedAt: row.started_at.toISOString(),
          finishedAt: row.finished_at.toISOString(),
          createdAt: row.created_at.toISOString(),
          orgMembershipId: row.org_membership_id,
          workflow: previews.get(row.id) ?? null,
        })),
        nextCursor,
      })
    },
  )

  app.get(
    "/v1/tool-activity/me",
    describeRoute({
      tags: ["Workflow Runs"],
      ...{ "x-mcp": false, "x-mcp-reason": "Personal tool activity is for the signed-in member's My Usage page." },
      summary: "List my tool activity",
      description: "Search the signed-in member’s own run receipts from the last 30 days, newest first. No tool inputs, outputs, or raw errors.",
      responses: {
        200: jsonResponse("The member’s tool activity.", z.object({
          runs: z.array(z.object({
            id: denTypeIdSchema("workflowRun"),
            status: z.enum(["succeeded", "failed"]),
            toolNames: z.array(z.string()),
            durationMs: z.number().int(),
            finishedAt: z.string().datetime(),
          })),
          nextCursor: nextCursorSchema,
        }).meta({ ref: "MemberToolActivityResponse" })),
        400: jsonResponse("Invalid tool activity search.", invalidRequestSchema),
        401: jsonResponse("Sign in to see your tool activity.", unauthorizedSchema),
        404: jsonResponse("The organization was not found, or tool activity is unavailable on this deployment.", z.object({
          error: z.enum(["organization_not_found", "feature_disabled"]),
          feature: z.literal("toolActivityHistory").optional(),
        })),
      },
    }),
    async (c, next) => {
      c.header("Cache-Control", "private, no-store")
      await next()
    },
    orgMemberRoute(),
    requireCloudDeployment("toolActivityHistory"),
    queryValidator(listWorkflowRunsQuerySchema.extend({ q: z.string().trim().max(120).optional() })),
    async (c) => {
      const context = c.get("organizationContext")
      const { limit, cursor, q } = c.req.valid("query")
      return c.json(await listMemberToolActivity(db, {
        organizationId: context.organization.id,
        orgMembershipId: context.currentMember.id,
        limit,
        cursor,
        search: q,
      }))
    },
  )

  app.all("/v1/codemode-runs", (c) => {
    const url = new URL(c.req.raw.url)
    url.pathname = "/v1/workflow-runs"
    return app.fetch(new Request(url, c.req.raw))
  })
}
