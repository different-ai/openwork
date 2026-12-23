import { timingSafeEqual } from "node:crypto"
import {
  pruneExpiredOAuthAccessTokens,
  pruneOrganizationAuditRetention,
  prunePlatformAuditEvents,
  refreshAuditUsageCounts,
} from "@openwork-ee/den-db/audit-log"
import type { Env, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { tokenRoute } from "../../middleware/index.js"
import { appLogger } from "../../observability/logger.js"
import { captureException } from "../../observability/runtime.js"
import { jsonResponse } from "../../openapi.js"
import { reconcileGithubConnectorTargets } from "../../workers/github-sync.js"

const logger = appLogger.child({ component: "internal_maintenance" })
const errorSchema = z.object({ error: z.enum(["not_found", "unauthorized", "invalid_request", "refresh_failed", "prune_failed", "reconcile_failed"]) })
const githubReconcileSchema = z.object({
  seeded: z.number().int().nonnegative(),
  resumed: z.number().int().nonnegative(),
  batches: z.number().int().nonnegative(),
  claimed: z.number().int().nonnegative(),
  probed: z.number().int().nonnegative(),
  enqueued: z.number().int().nonnegative(),
  skippedSyncing: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  durationMs: z.number().int().nonnegative(),
})
const usageRefreshSchema = z.object({ organizations: z.number().int().nonnegative(), refreshedAt: z.string().datetime() })
const retentionPruneRequestSchema = z.object({
  dryRun: z.boolean().optional(),
  maxBatches: z.number().int().min(1).max(500).optional(),
  platformBatchSize: z.number().int().min(1).max(10_000).optional(),
  organizationBatchSize: z.number().int().min(1).max(2000).optional(),
  oauthBatchSize: z.number().int().min(1).max(10_000).optional(),
  platformRetentionDays: z.number().int().min(1).max(3650).optional(),
  organizationRetentionDays: z.number().int().min(1).max(3650).nullable().optional(),
  oauthTokenGraceDays: z.number().int().min(1).max(365).optional(),
  includePlatform: z.boolean().optional(),
  includeOrganization: z.boolean().optional(),
  includeOAuthTokens: z.boolean().optional(),
}).strict()
const retentionPruneResponseSchema = z.object({
  dryRun: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  platform: z.object({
    deleted: z.number().int().nonnegative(),
    batches: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    cutoff: z.string().datetime(),
    dryRun: z.boolean(),
  }).nullable(),
  organization: z.object({
    operationsDeleted: z.number().int().nonnegative(),
    eventsDeleted: z.number().int().nonnegative(),
    resourcesDeleted: z.number().int().nonnegative(),
    batches: z.number().int().nonnegative(),
    organizationsTouched: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    cutoff: z.string().datetime().nullable(),
    dryRun: z.boolean(),
  }).nullable(),
  oauthAccessTokens: z.object({
    deleted: z.number().int().nonnegative(),
    scanned: z.number().int().nonnegative(),
    batches: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    cutoff: z.string().datetime(),
    dryRun: z.boolean(),
  }).nullable(),
})

function constantTimeEquals(a: string, b: string) {
  const left = new Uint8Array(Buffer.from(a))
  const right = new Uint8Array(Buffer.from(b))
  return left.length === right.length && timingSafeEqual(left, right)
}

function isAuthorized(header: string | undefined, token: string) {
  const bearer = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null
  return bearer !== null && constantTimeEquals(bearer, token)
}

export function registerInternalRoutes<T extends Env>(app: Hono<T>) {
  app.post(
    "/internal/audit/usage/refresh",
    describeRoute({
      "x-mcp": false,
      tags: ["Internal"],
      security: [{ maintenanceToken: [] }],
      summary: "Recompute audit usage totals",
      description: "Recomputes every organization's audit usage totals (retained operations, events, logical bytes) from the stored rows and saves them with the time they were measured. The audit write path never updates these totals, so a scheduled caller runs this (daily by default). Answers 404 when DEN_MAINTENANCE_TOKEN is not configured.",
      responses: {
        200: jsonResponse("Totals recomputed.", usageRefreshSchema),
        401: jsonResponse("Missing or wrong maintenance token.", errorSchema),
        404: jsonResponse("Maintenance endpoints are not configured on this deployment.", errorSchema),
        500: jsonResponse("The refresh failed; totals keep their previous values.", errorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      const token = env.maintenanceToken
      if (!token) return c.json({ error: "not_found" }, 404)
      if (!isAuthorized(c.req.header("authorization"), token)) return c.json({ error: "unauthorized" }, 401)
      const startedAt = Date.now()
      try {
        if (env.auditRetention.usageRefreshBatchLimit > 0) {
          const maxBatches = env.auditRetention.usageRefreshBatchLimit
          const [platform, organization, oauthAccessTokens] = await Promise.all([
            prunePlatformAuditEvents(db, { retentionDays: env.auditRetention.platformDays, maxBatches }),
            pruneOrganizationAuditRetention(db, { retentionDays: env.auditRetention.organizationDays, maxBatches }),
            pruneExpiredOAuthAccessTokens(db, { graceDays: env.auditRetention.oauthTokenGraceDays, maxBatches }),
          ])
          logger.info("audit retention prune completed during usage refresh", {
            platform_deleted: platform.deleted,
            org_operations_deleted: organization.operationsDeleted,
            oauth_tokens_deleted: oauthAccessTokens.deleted,
          })
        }
        const summary = await refreshAuditUsageCounts(db)
        logger.info("audit usage totals refreshed", { organizations: summary.organizations, duration_ms: Date.now() - startedAt })
        return c.json(summary)
      } catch (error) {
        logger.error("audit usage refresh failed", { duration_ms: Date.now() - startedAt, error_name: error instanceof Error ? error.name : typeof error })
        return c.json({ error: "refresh_failed" }, 500)
      }
    },
  )

  app.post(
    "/internal/audit/retention/prune",
    describeRoute({
      "x-mcp": false,
      tags: ["Internal"],
      security: [{ maintenanceToken: [] }],
      summary: "Prune expired audit and OAuth token rows in bounded batches",
      description: "Runs bounded, indexed batch deletion for expired platform_audit_event rows, delete_oldest organization audit operations beyond retention/allowance, and expired oauthAccessToken rows. Supports dryRun=true to preview candidates without deleting. Answers 404 when DEN_MAINTENANCE_TOKEN is not configured.",
      responses: {
        200: jsonResponse("Retention prune batch finished.", retentionPruneResponseSchema),
        400: jsonResponse("Invalid prune options.", errorSchema),
        401: jsonResponse("Missing or wrong maintenance token.", errorSchema),
        404: jsonResponse("Maintenance endpoints are not configured on this deployment.", errorSchema),
        500: jsonResponse("The prune failed; remaining rows are retried on the next run.", errorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      const token = env.maintenanceToken
      if (!token) return c.json({ error: "not_found" }, 404)
      if (!isAuthorized(c.req.header("authorization"), token)) return c.json({ error: "unauthorized" }, 401)
      let body: z.infer<typeof retentionPruneRequestSchema> = {}
      const rawText = await c.req.text()
      if (rawText.trim().length > 0) {
        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(rawText)
        } catch {
          return c.json({ error: "invalid_request" }, 400)
        }
        const parsed = retentionPruneRequestSchema.safeParse(parsedJson)
        if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
        body = parsed.data
      }
      const startedAt = Date.now()
      const dryRun = body.dryRun === true
      const maxBatches = body.maxBatches ?? 25
      try {
        const platform = body.includePlatform === false
          ? null
          : await prunePlatformAuditEvents(db, {
            retentionDays: body.platformRetentionDays ?? env.auditRetention.platformDays,
            batchSize: body.platformBatchSize,
            maxBatches,
            dryRun,
          })
        const organization = body.includeOrganization === false
          ? null
          : await pruneOrganizationAuditRetention(db, {
            retentionDays: body.organizationRetentionDays === undefined ? env.auditRetention.organizationDays : body.organizationRetentionDays,
            batchSize: body.organizationBatchSize,
            maxBatches,
            dryRun,
          })
        const oauthAccessTokens = body.includeOAuthTokens === false
          ? null
          : await pruneExpiredOAuthAccessTokens(db, {
            graceDays: body.oauthTokenGraceDays ?? env.auditRetention.oauthTokenGraceDays,
            batchSize: body.oauthBatchSize,
            maxBatches,
            dryRun,
          })
        const durationMs = Date.now() - startedAt
        logger.info("audit retention prune finished", {
          dry_run: dryRun,
          duration_ms: durationMs,
          platform_deleted: platform?.deleted ?? 0,
          org_operations_deleted: organization?.operationsDeleted ?? 0,
          oauth_tokens_deleted: oauthAccessTokens?.deleted ?? 0,
        })
        return c.json({ dryRun, durationMs, platform, organization, oauthAccessTokens })
      } catch (error) {
        logger.error("audit retention prune failed", { duration_ms: Date.now() - startedAt, error_name: error instanceof Error ? error.name : typeof error })
        captureException(error, { component: "audit_retention_prune" })
        return c.json({ error: "prune_failed" }, 500)
      }
    },
  )

  app.post(
    "/internal/github/reconcile/run",
    describeRoute({
      "x-mcp": false,
      tags: ["Internal"],
      security: [{ maintenanceToken: [] }],
      summary: "Check GitHub connectors for new commits",
      description: "Checks due GitHub connector targets against their branch heads and queues a resync for each one that moved. Reads due targets in pages and stops when none are due or the run's page or time budget is used; hasMore says due targets are left for the next run. Safe to call while another run is going: each target is claimed by one run. A scheduled caller runs this every few minutes. Answers 404 when DEN_MAINTENANCE_TOKEN is not configured.",
      responses: {
        200: jsonResponse("Run finished.", githubReconcileSchema),
        401: jsonResponse("Missing or wrong maintenance token.", errorSchema),
        404: jsonResponse("Maintenance endpoints are not configured on this deployment.", errorSchema),
        500: jsonResponse("The run failed; targets it claimed are retried once their claim passes.", errorSchema),
      },
    }),
    tokenRoute,
    async (c) => {
      const token = env.maintenanceToken
      if (!token) return c.json({ error: "not_found" }, 404)
      if (!isAuthorized(c.req.header("authorization"), token)) return c.json({ error: "unauthorized" }, 401)
      const startedAt = Date.now()
      try {
        const summary = await reconcileGithubConnectorTargets()
        return c.json({ ...summary, durationMs: Date.now() - startedAt })
      } catch (error) {
        logger.error("github reconcile run failed", { duration_ms: Date.now() - startedAt, error_name: error instanceof Error ? error.name : typeof error })
        captureException(error, { component: "github_reconcile_run" })
        return c.json({ error: "reconcile_failed" }, 500)
      }
    },
  )
}
