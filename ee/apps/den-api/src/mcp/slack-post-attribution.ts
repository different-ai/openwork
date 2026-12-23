import { and, eq, inArray, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable as Run, AutomationTable as Automation } from "@openwork-ee/den-db/schema"
import { isDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { isListenerRunKey } from "../listeners/repository.js"
import type { SlackPostAttribution } from "../slack-assistant/bot-post.js"
import { automationRunId, personalAgentExecution } from "./workbot-turn-limits.js"

export async function slackPostAttribution(input: {
  organizationId: DenTypeId<"organization">
  memberId: DenTypeId<"member">
  scopes: ReadonlySet<string>
  agentName?: string
}): Promise<SlackPostAttribution> {
  const { agentName, scopes } = input
  const execution = personalAgentExecution(scopes)
  const runId = execution?.kind === "run" ? execution.id : automationRunId(scopes)
  if (execution?.kind === "chat" || runId === undefined) return { agentName, trigger: "manual" }
  const [run] = isDenTypeId("automationRun", runId) ? await db.$primary
    .select({ trigger: Run.trigger, key: Run.idempotency_key })
    .from(Run).innerJoin(Automation, eq(Automation.id, Run.automation_id))
    .where(and(eq(Run.id, runId), eq(Automation.organization_id, input.organizationId),
      eq(sql`coalesce(${Run.acting_member_id}, ${Automation.owner_member_id})`, input.memberId),
      inArray(Run.status, ["claimed", "running"]), isNull(Run.cancel_requested_at))).limit(1) : []
  if (!run) return { agentName, trigger: "unknown" }
  return { agentName, trigger: run.trigger === "manual" && isListenerRunKey(run.key) ? "event" : run.trigger }
}
