import type { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { PERSONAL_AGENT_NAME_MAX_LENGTH, PERSONAL_AGENT_ROUTINE_STATE_MAX_LENGTH, personalAgentBriefSchema, rememberForPersonalAgentSchema } from "@openwork/types/den/personal-agents"
import { canManagePersonalAgent, personalAgentAccess, personalAgentOwnerScope, type PersonalAgentAccess } from "../personal-agents/access.js"
import { PERSONAL_AGENT_MEMORY_ERRORS, rememberPersonalAgentNote, rememberPersonalAgentRunNote, savePersonalAgentRoutineState } from "../personal-agents/memory.js"
import { personalAgentExecutionContext } from "../personal-agents/permissions-dispatch.js"
import { recordsRequiringApproval } from "../personal-agents/record-permissions.js"
import { createPersonalAgentChangeRequest } from "../personal-agents/requests.js"
import { personalAgentService } from "../personal-agents/service.js"
import type { PersonalAgentExecution } from "./workbot-turn-limits.js"

export const AGENT_REMEMBER_TOOL_NAME = "agent_remember"
export const AGENT_NOTE_PROGRESS_TOOL_NAME = "agent_note_progress"
export const AGENT_UPDATE_SELF_TOOL_NAME = "agent_update_self"

const notLive = "This run is no longer active or no longer has access to this agent."
const paused = "An admin paused this agent."
const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

const updateSelfSchema = z.object({
  name: z.string().trim().min(1).max(PERSONAL_AGENT_NAME_MAX_LENGTH).optional().describe("This agent's new name."),
  brief: personalAgentBriefSchema.optional().describe("This agent's whole new brief. It replaces the old one, so keep what still applies."),
}).strict()

function result(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) }
}

export function registerAgentMemoryTools(server: McpServer, input: {
  organizationId: string
  execution: PersonalAgentExecution
  memberId: string
  userId?: string
}) {
  const { execution } = input
  async function runAccess() {
    const context = await personalAgentExecutionContext(execution, input.organizationId, input.memberId, input.userId)
    if (!context) return { error: notLive } as const
    if (context.paused) return { error: paused } as const
    const caller = { organizationId: input.organizationId, memberId: context.memberId }
    const access = await personalAgentAccess(caller, context.agentId, true)
    if (access?.state !== "active") return { error: notLive } as const
    if (access.pausedAt !== null) return { error: paused } as const
    return { access, caller }
  }

  function savesNotesDirectly(access: PersonalAgentAccess) {
    return execution.kind === "run" ? access.role === "owner" : canManagePersonalAgent(access.role)
  }

  async function saveNote(access: PersonalAgentAccess, memberId: string, note: string) {
    if (execution.kind === "run") return rememberPersonalAgentRunNote({ organizationId: input.organizationId, memberId, agentId: access.agentId, runId: execution.id, note })
    try {
      await rememberPersonalAgentNote(access, memberId, note)
      return true
    } catch (error) {
      if (error instanceof Error && ["personal_agent_forbidden", "personal_agent_not_found"].includes(error.message)) return false
      throw error
    }
  }

  server.registerTool(AGENT_REMEMBER_TOOL_NAME, {
    title: "Remember a note",
    description: "Keep one short preference, decision, or fact for future runs and chats. Never save secrets or passwords. The result says whether it was saved or waits for the owner's approval.",
    annotations,
    inputSchema: rememberForPersonalAgentSchema,
  }, async ({ note }) => {
    const context = await runAccess()
    if (!context.access) return result(context.error, true)
    const { access, caller } = context
    if (!savesNotesDirectly(access) || (await recordsRequiringApproval(access, ["agent_memory"])).has("agent_memory")) {
      await createPersonalAgentChangeRequest(access, caller, { summary: `Remember: ${note.slice(0, 120)}`, change: { memoryNote: note } })
      return result("The note is waiting for the owner's approval. It has not been saved yet.")
    }
    try {
      return await saveNote(access, caller.memberId, note) ? result("Saved the note for future runs and chats.") : result(notLive, true)
    } catch (error) {
      if (error instanceof Error && error.message === "personal_agent_memory_full") return result(PERSONAL_AGENT_MEMORY_ERRORS[error.message], true)
      throw error
    }
  })

  server.registerTool(AGENT_UPDATE_SELF_TOOL_NAME, {
    title: "Change this agent's name or brief",
    description: "Rename this agent or rewrite its brief, the standing instructions every run and chat starts from, when the person asks. Send only what changes. A new brief replaces the old one whole. Only the owner or a manager can rename the agent, and a new brief from anyone but the owner waits for the owner's approval.",
    annotations,
    inputSchema: updateSelfSchema,
  }, async ({ name, brief }) => {
    if (name === undefined && brief === undefined) return result("Send a new name, a new brief, or both.", true)
    const context = await runAccess()
    if (!context.access) return result(context.error, true)
    const { access, caller } = context
    if (name !== undefined && !canManagePersonalAgent(access.role)) {
      return result("Only the owner or a manager can rename this agent. Nothing was changed.", true)
    }
    const asks = await recordsRequiringApproval(access, ["agent", "agent_brief"])
    if (name !== undefined && asks.has("agent")) {
      return result("This rename needs approval. Request it through OpenWork's updatePersonalAgent tool. Nothing was changed.", true)
    }
    const briefWaits = brief !== undefined && (access.role !== "owner" || asks.has("agent_brief"))
    const changes = { ...(name === undefined ? {} : { name }), ...(brief === undefined || briefWaits ? {} : { brief }) }
    const updated = Object.keys(changes).length > 0
      ? await personalAgentService.update(personalAgentOwnerScope(access), access.agentId, changes, caller.memberId)
      : undefined
    if (updated === null) return result(notLive, true)
    if (briefWaits) await createPersonalAgentChangeRequest(access, caller, { summary: "Change the brief", change: { brief } })
    return result([
      updated && name !== undefined ? `Renamed this agent to ${updated.agent.name}.` : null,
      briefWaits ? "The new brief is waiting for the owner's approval. It has not been changed yet."
        : brief === undefined ? null : "Saved the new brief. It applies from the next run or message.",
    ].filter(Boolean).join(" "))
  })

  if (execution.kind !== "run") return
  server.registerTool(AGENT_NOTE_PROGRESS_TOOL_NAME, {
    title: "Save routine progress",
    description: "Before you finish, record what you did and what the next run should not do again. Use IDs or titles. Progress is saved only when this run is for the owner.",
    annotations: { ...annotations, idempotentHint: true },
    inputSchema: z.object({ state: z.string().trim().min(1).max(PERSONAL_AGENT_ROUTINE_STATE_MAX_LENGTH) }).strict(),
  }, async ({ state }) => {
    const context = await runAccess()
    if (!context.access) return result(context.error, true)
    const { access, caller } = context
    if (access.role !== "owner") return result("Progress was not saved. Only a run for the owner can save progress.")
    const saved = await savePersonalAgentRoutineState({ ...caller, agentId: access.agentId, runId: execution.id, state, writtenByAgent: true })
    return saved ? result("Saved the progress for this routine's next run.") : result(notLive, true)
  })
}
