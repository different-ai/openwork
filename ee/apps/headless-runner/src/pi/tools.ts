import { defineExtension, defineTool, hook, ToolResultEntry, ToolTask, type EntryRecord, type ToolExecutionResult } from "@earendil-works/pi-durable"
import { z } from "zod"
import { desktopToolsFor, desktopViewRefused } from "../desktop-views.js"
import { FILE_TOOLS, FILE_TOOL_NAMES, runFileTool } from "../files.js"
import { isAgentChatTool, MAX_TOOL_OUTPUT_CHARS } from "../mcp.js"
import { runSavedFileTool, SAVED_FILE_TOOLS, SAVED_FILE_TOOL_NAMES } from "../saved-files.js"
import { toolAppSchema, type ToolMessage, type ToolResult } from "../types.js"
import type { PiTools, PiToolsInput } from "./contract.js"

export const AGENT_CHAT_TOOLS_EXTENSION = "openwork-agent-chat-tools"

export function piComputerCallKey(taskId: number, callId: string): string {
  return `pi-durable/${taskId}/${callId}`
}

const fail = (output: string): ToolResult => ({ output, isError: true })
const unknownTool = (name: string) => fail(`Unknown tool: ${name}`)
const malformedArguments = "Tool arguments were not a JSON object."
const resultDetails = z.object({
  output: z.string(),
  app: toolAppSchema.optional(),
  documents: z.array(z.object({ mediaType: z.literal("application/pdf"), data: z.string(), name: z.string() })).optional(),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function piToolResult(callId: string, name: string, result: ToolResult): ToolExecutionResult {
  const { output, isError, images, documents, app } = result
  return {
    output: [{ type: "text", text: output }, ...(images ?? []).map(image => ({ type: "image" as const, mimeType: image.mediaType, data: image.data }))],
    isError,
    details: {
      callId, name, output, isError,
      imageCount: images?.length ?? 0,
      documentCount: documents?.length ?? 0,
      ...(app ? { app } : {}),
      ...(documents?.length ? { documents } : {}),
    },
  }
}

export function toolMessageFromPiEntry(entry: EntryRecord): ToolMessage | null {
  if (!ToolResultEntry.is(entry)) return null
  const result = entry.model?.[0]
  if (result?.role !== "toolResult") return null
  const details = resultDetails.safeParse(result.details)
  const diagnostics = entry.data?.diagnostics ?? []
  const content = diagnostics.length ? result.content.slice(0, -1) : result.content
  const text = content.flatMap(item => item.type === "text" ? [item.text] : [])
  const diagnosticText = diagnostics.map(diagnostic => diagnostic.code === "tool_unavailable" ? unknownTool(result.toolName).output : diagnostic.message)
  const images = content.flatMap(item => item.type === "image" ? [{ mediaType: item.mimeType, data: item.data }] : [])
  const projected = details.data
  return {
    role: "tool", callId: result.toolCallId, name: result.toolName, isError: result.isError,
    output: projected?.output ?? [...text, ...diagnosticText].join("\n"),
    ...(images.length ? { images } : {}),
    ...(projected?.documents?.length ? { documents: projected.documents } : {}),
    ...(projected?.app ? { app: projected.app } : {}),
  }
}

export function agentChatTools(input: PiToolsInput): PiTools {
  const { session, store } = input
  const sessionId = session.id
  const files = session.files ? input.files : undefined
  const computer = session.computer && input.computer?.available?.(sessionId) !== false ? input.computer : undefined
  const desktopTools = session.desktop ? desktopToolsFor(computer?.desktopTools ?? [], session.desktopViews) : []
  const desktopRun = session.desktop ? computer?.desktopRun : undefined
  const mcpTools = input.mcpTools.filter(tool => isAgentChatTool(tool.name))
  const mcpNames = new Set(mcpTools.map(tool => tool.name))
  const specs = [...mcpTools, ...(files ? [...FILE_TOOLS, ...SAVED_FILE_TOOLS] : []), ...(computer?.tools ?? []), ...desktopTools]

  async function dispatch(name: string, args: Record<string, unknown>, signal: AbortSignal, callKey: string): Promise<ToolResult> {
    if (files && FILE_TOOL_NAMES.has(name)) {
      return runFileTool(store, sessionId, name, args, null)
    }
    if (files && SAVED_FILE_TOOL_NAMES.has(name)) {
      try {
        return await runSavedFileTool(files, store, sessionId, name, args)
      } catch (error: unknown) {
        return fail(`File tool failed: ${error instanceof Error ? error.message : "unknown error"}`)
      }
    }
    if (name === "desktop" && desktopRun) {
      signal.throwIfAborted()
      const refused = desktopViewRefused(session.desktopViews, args)
      if (refused) return refused
      try {
        return await desktopRun.call(computer, sessionId, args, signal, { browserRecovery: false })
      } catch (error: unknown) {
        signal.throwIfAborted()
        return fail(error instanceof Error ? error.message : "Desktop unavailable")
      }
    }
    if (computer?.toolNames.has(name)) {
      signal.throwIfAborted()
      try {
        return await computer.run(sessionId, name, args, callKey)
      } catch (error: unknown) {
        return fail(`The computer didn't respond: ${error instanceof Error ? error.message : "unknown error"}. Its outcome is unknown; check before repeating it.`)
      }
    }
    if (!mcpNames.has(name)) return unknownTool(name)
    signal.throwIfAborted()
    try {
      const tools = input.mcp()
      if (!tools) return unknownTool(name)
      const result = await tools.call(name, args, signal)
      if (session.files) return result
      const { app: _app, ...withoutApp } = result
      return withoutApp
    } catch {
      signal.throwIfAborted()
      return fail("The connected app tool did not respond. Check its outcome before retrying.")
    }
  }

  const extension = defineExtension({
    name: AGENT_CHAT_TOOLS_EXTENSION,
    tools: specs.map(spec => defineTool({
      name: spec.name,
      description: spec.description,
      parameters: spec.inputSchema,
      executionMode: spec.readOnly ? "parallel" : "sequential",
      replay: "unsafe",
      outputLimits: { maxBytes: 4 * MAX_TOOL_OUTPUT_CHARS + 128, maxLines: MAX_TOOL_OUTPUT_CHARS + 128 },
      async execute(args, api, context) {
        const signal = context.abortSignal ?? new AbortController().signal
        const result = isRecord(args)
          ? await dispatch(spec.name, args, signal, piComputerCallKey(api.taskId, api.callId))
          : fail(malformedArguments)
        return piToolResult(api.callId, spec.name, result)
      },
    })),
    hooks: [hook(ToolTask, {
      afterTool(call, result) {
        if (result.diagnostics?.some(diagnostic => diagnostic.code === "tool_unavailable")) {
          return piToolResult(call.id, call.name, unknownTool(call.name))
        }
        if (result.diagnostics?.some(diagnostic => diagnostic.code === "invalid_arguments")) {
          const malformed = call.argumentsError || !isRecord(call.arguments)
          const refused = !malformed && call.name === "desktop" && desktopRun ? desktopViewRefused(session.desktopViews, call.arguments) : null
          return piToolResult(call.id, call.name, refused ?? fail(malformed ? malformedArguments : `Invalid arguments for tool "${call.name}".`))
        }
      },
    })],
  })
  return { extension, specs }
}
