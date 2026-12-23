import { StringDecoder } from "node:string_decoder"
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { appLogger } from "../../observability/logger.js"
import { withPrimaryReads } from "../../read-routing.js"
import { PluginArchAuthorizationError } from "../../routes/org/plugin-system/access.js"
import { WORKFLOW_MARKDOWN_RENDERER_VERSION } from "../../workflow-artifacts.js"
import { getWorkflowSnapshot } from "../../workflows.js"
import { listAccessibleWorkflows } from "../marketplace-capabilities.js"
import type { LibraryToolContext } from "./context.js"
import { findLatestReadableWorkflowResult } from "./workflow-results.js"

const defaultListSize = 50
const maxListSize = 100
const maxDescriptionLength = 4_000
const maxResultPartBytes = 200_000
const lookupBatchSize = 8
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const workflowNameSchema = z.string().min(1).max(160).describe("Stable identifier of a saved workflow in the workspace workflow list.")
const listOutputSchema = z.strictObject({
  workflows: z.array(z.strictObject({
    name: workflowNameSchema,
    title: z.string(),
    description: z.string().max(maxDescriptionLength).nullable(),
    lastRunAt: z.iso.datetime().optional().describe("Completion time of the most recent readable saved result, if any."),
  })).max(maxListSize),
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
})
const resultOutputSchema = z.strictObject({
  name: workflowNameSchema,
  producedAt: z.iso.datetime(),
  text: z.string().max(maxResultPartBytes),
  data: z.unknown().optional().describe("The original JSON result, omitted when it exceeds the result size limit."),
  truncated: z.boolean(),
})

function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] }
}

function isWorkflowUnavailable(error: unknown) {
  return error instanceof PluginArchAuthorizationError || (error instanceof Error &&
    (error.message === "workflow_not_found" || error.message === "workflow_version_not_found"))
}

function boundedDescription(description: string | null) {
  if (description === null || description.length <= maxDescriptionLength) return description
  const suffix = "... [Description truncated.]"
  return description.slice(0, maxDescriptionLength - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix
}

export function registerLibraryWorkflowTools(server: McpServer, context: LibraryToolContext): void {
  server.registerTool("list_workflows", {
    title: "List workflows",
    description: "Lists saved workflows visible to the signed-in OpenWork member, with their identifiers, titles, descriptions, and the completion time of the latest readable saved result when available. Does not run workflows.",
    inputSchema: z.strictObject({
      query: z.string().trim().max(255).optional().describe("Case-insensitive match on the workflow identifier, title, or description."),
      limit: z.number().int().min(1).max(maxListSize).optional().describe("Maximum number of workflows returned. Defaults to 50."),
    }),
    outputSchema: listOutputSchema,
    annotations,
  }, async ({ query, limit = defaultListSize }): Promise<CallToolResult> => withPrimaryReads(async () => {
    try {
      const actor = await context.loadActor()
      if (!actor) return toolError("This connection does not have access to an active OpenWork workspace.")
      const needle = query?.toLowerCase()
      const visible = await listAccessibleWorkflows(context)
      const matches = needle ? visible.filter(({ configObjectId, title, description }) =>
        [configObjectId, title, description].some((value) => value?.toLowerCase().includes(needle))) : visible
      const page = matches.slice(0, limit)
      const workflows: z.infer<typeof listOutputSchema>["workflows"] = []
      for (let start = 0; start < page.length; start += lookupBatchSize) {
        workflows.push(...await Promise.all(page.slice(start, start + lookupBatchSize).map(async ({ configObjectId, title, description }) => {
          const latest = await findLatestReadableWorkflowResult(actor, configObjectId).catch((error: unknown) => {
            if (isWorkflowUnavailable(error)) return null
            throw error
          })
          return {
            name: configObjectId,
            title,
            description: boundedDescription(description),
            ...(latest ? { lastRunAt: latest.finishedAt.toISOString() } : {}),
          }
        })))
      }
      const payload: z.infer<typeof listOutputSchema> = { workflows, total: matches.length, truncated: matches.length > limit }
      return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload }
    } catch (error) {
      appLogger.warn("mcp_library_list_workflows_failed", { error: error instanceof Error ? error.message : "unknown" })
      return toolError("OpenWork could not list saved workflows right now.")
    }
  }))

  server.registerTool("get_workflow_result", {
    title: "Read workflow result",
    description: "Returns the most recent readable saved result of a successful workflow run, with its completion time, saved text, and structured data when available. Does not run or refresh the workflow.",
    inputSchema: z.strictObject({ name: workflowNameSchema }),
    outputSchema: resultOutputSchema,
    annotations,
  }, async ({ name }): Promise<CallToolResult> => withPrimaryReads(async () => {
    try {
      const actor = await context.loadActor()
      if (!actor) return toolError("This workflow is not available to you.")
      const [workflow] = await listAccessibleWorkflows({ ...context, configObjectIds: new Set([name]) })
      if (!workflow) return toolError("This workflow is not available to you.")
      const latest = await findLatestReadableWorkflowResult(actor, name)
      const snapshot = latest ? await getWorkflowSnapshot({ context: actor, configObjectId: name, receiptId: latest.receiptId }) : null
      if (!snapshot || snapshot.status !== "succeeded" || snapshot.contentDeletedAt !== null
        || snapshot.markdown === null || snapshot.resultDigest === null || snapshot.rendererVersion !== WORKFLOW_MARKDOWN_RENDERER_VERSION) {
        return toolError("No saved result is available for this workflow.")
      }

      const markdown = Buffer.from(snapshot.markdown, "utf8")
      const includeData = Buffer.byteLength(JSON.stringify(snapshot.value), "utf8") <= maxResultPartBytes
      const payload: z.infer<typeof resultOutputSchema> = {
        name,
        producedAt: snapshot.finishedAt,
        text: markdown.length > maxResultPartBytes
          ? new StringDecoder("utf8").write(markdown.subarray(0, maxResultPartBytes)) : snapshot.markdown,
        ...(includeData ? { data: snapshot.value } : {}),
        truncated: markdown.length > maxResultPartBytes || !includeData,
      }
      const notice = payload.truncated ? "\n\n[Saved result truncated.]" : ""
      return {
        content: [{ type: "text", text: `Saved result produced at ${payload.producedAt}\n\n${payload.text}${notice}` }],
        structuredContent: payload,
      }
    } catch (error) {
      if (isWorkflowUnavailable(error)) return toolError("This workflow is not available to you.")
      appLogger.warn("mcp_library_get_workflow_result_failed", { error: error instanceof Error ? error.message : "unknown" })
      return toolError("OpenWork could not read the saved workflow result right now.")
    }
  }))
}
