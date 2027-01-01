import { z } from "zod"
import { CLOUD_FILE_BYTES, toolInput, useApprovedCloudDrive } from "./approvals.js"
import { enabledConnection, type Caller } from "./connection.js"
import { DriveError } from "./model.js"

const input = toolInput.omit({ requestId: true }).extend({
  expectedVersion: z.uuid().optional().describe("Use the current file id from list to download or replace a file. Omit for new files."),
  content: z.string().max(CLOUD_FILE_BYTES).optional().describe("Text to save. Supply either content or contentBase64 for upload only."),
  contentBase64: z.base64().max(4 * Math.ceil(CLOUD_FILE_BYTES / 3)).optional().describe("Base64 bytes for a binary upload."),
})

function format(result: Awaited<ReturnType<typeof useApprovedCloudDrive>>) {
  if ("contentBase64" in result && typeof result.contentBase64 === "string") {
    const bytes = Buffer.from(result.contentBase64, "base64")
    const content = bytes.toString("utf8")
    if (Buffer.from(content).equals(bytes) && !content.includes("\0")) {
      const text = JSON.stringify({ item: result.item, content })
      if (text.length <= 48_000) return text
    }
  }
  return JSON.stringify(result)
}

export const cloudDrive = {
  inputSchema: z.toJSONSchema(input, { target: "draft-7" }),
  enabled: async (actor: Caller) => Boolean(await enabledConnection(actor)),
  async execute(actor: Caller, args: Record<string, unknown>, proof: { requestId: string; idempotencyKey: string }) {
    const parsed = input.safeParse(args)
    if (!parsed.success || (parsed.data.content !== undefined && parsed.data.contentBase64 !== undefined)) {
      return { status: 400, body: { error: "invalid_agent_tool_request" } } as const
    }
    const { content, contentBase64, ...request } = parsed.data
    try {
      const result = await useApprovedCloudDrive(actor, {
        ...request, contentBase64: content !== undefined ? Buffer.from(content).toString("base64") : contentBase64,
      }, proof)
      return { status: 200, body: { text: format(result) } } as const
    } catch (error) {
      if (!(error instanceof DriveError) || error.status === 503) throw error
      if (error.status === 400) return { status: 400, body: { error: "invalid_agent_tool_request" } } as const
      return { status: 403, body: { error: "not_allowed", message: error.message } } as const
    }
  },
}
