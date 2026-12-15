import { and, desc, eq, isNotNull, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { WorkflowRunTable } from "@openwork-ee/den-db/schema"
import { db } from "../../db.js"
import type { PluginArchActorContext } from "../../routes/org/plugin-system/access.js"
import { WORKFLOW_MARKDOWN_RENDERER_VERSION } from "../../workflow-artifacts.js"
import { snapshotReadAccess } from "../../workflow-snapshot-state.js"
import { getWorkflowAccess } from "../../workflows.js"

export async function findLatestReadableWorkflowResult(context: PluginArchActorContext, name: string) {
  const { configObjectId } = await getWorkflowAccess({ context, configObjectId: name })
  const { organization, currentMember } = context.organizationContext
  const run = WorkflowRunTable
  const [latest] = await db.$primary.select({ receiptId: run.id, finishedAt: run.finished_at }).from(run)
    .where(and(
      eq(run.organization_id, organization.id),
      eq(run.config_object_id, configObjectId),
      snapshotReadAccess(currentMember.id),
      isNotNull(run.config_object_version_id),
      isNotNull(run.plugin_id),
      eq(run.status, "succeeded"),
      isNull(run.artifact_content_deleted_at),
      isNotNull(run.result_markdown),
      isNotNull(run.result_digest),
      eq(sql`BINARY ${run.renderer_version}`, WORKFLOW_MARKDOWN_RENDERER_VERSION),
    ))
    .orderBy(desc(run.finished_at), desc(run.id)).limit(1)
  return latest ?? null
}
