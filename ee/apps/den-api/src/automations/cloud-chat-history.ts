import { createHash } from "node:crypto"
import type { AutomationRun } from "@openwork/types/automations"
import { webHistoryChatSchema, webHistoryDigest, webHistoryResultSchema } from "@openwork/types/den/web-history"
import { chatCellHistoryRequest } from "../remote-sessions/chat-cell.js"
import { signalCloudChatChanged } from "../remote-sessions/work-signal.js"

type Run = Pick<AutomationRun, "id" | "providerId" | "modelId" | "startedAt" | "createdAt" | "finishedAt" | "updatedAt" | "usage" | "resultSummary" | "status">

export async function copyAutomationChat(
  owner: { organizationId: string; userId: string },
  { run, name, sessionId, instructions, answer }: { run: Run; name: string; sessionId: string; instructions: string; answer?: string },
) {
  const created = run.startedAt ?? run.createdAt
  const updated = run.finishedAt ?? run.updatedAt
  const id = "msg_" + createHash("sha256").update(run.id).digest("hex").slice(0, 30)
  const outcome = run.status === "succeeded" ? "succeeded" : run.status === "cancelled" ? "interrupted" : "failed"
  const text = outcome === "succeeded" ? answer || run.resultSummary || "Automation completed."
    : `This Automation was ${outcome === "failed" ? "unsuccessful" : "cancelled"}. See Automations for run details.`
  const chat = webHistoryChatSchema.parse({
    id: sessionId, title: `Automation: ${name}`, time: { created, updated },
    cost: (run.usage.costMicros ?? 0) / 1_000_000,
    tokens: { input: run.usage.inputTokens ?? 0, output: run.usage.outputTokens ?? 0, reasoning: 0, cache: { read: 0, write: 0 } },
    messages: [
      { id: id + "01", type: "user", time: { created }, text: instructions },
      { id: id + "02", type: "assistant", time: { created, completed: updated }, agent: "build", finish: "stop",
        model: { id: run.modelId, providerID: run.providerId }, content: [{ type: "text", text }] },
    ],
  })
  const digest = await webHistoryDigest(`${owner.organizationId}:${owner.userId}`, chat)
  const send = () => chatCellHistoryRequest(owner, { mode: "copy", sessionId, digest, chat })
  const first = await send().catch(() => null)
  const response = !first || first.status >= 500 ? await send() : first
  if (!response.ok || webHistoryResultSchema.parse(await response.json()).digest !== digest) throw new Error("automation_chat_copy_failed")
  signalCloudChatChanged(owner, sessionId)
}
