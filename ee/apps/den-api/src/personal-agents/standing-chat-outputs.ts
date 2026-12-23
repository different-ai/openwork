import type { RunnerMessage, RunnerSavedFile } from "@openwork-ee/headless-protocol"
import type { PersonalAgentArtifact } from "@openwork/types/den/personal-agents"

export const STANDING_CHAT_APP_MEDIA_TYPE = "application/vnd.openwork.app"
export const STANDING_CHAT_APP_ID_PREFIX = "app:"

type TurnWindow = {
  id: string
  status: "running" | "succeeded" | "failed"
  createdAt: Date
  finishedAt: Date | null
}

function fileOutputsOf(files: readonly RunnerSavedFile[], startedAt: number, finishedAt: number | null): PersonalAgentArtifact[] {
  const until = finishedAt === null ? Number.POSITIVE_INFINITY : finishedAt + 1_000
  const during = (at: number) => at >= startedAt && at <= until
  const made = files
    .filter((file) => file.source === "agent" && (during(file.createdAt) || (file.updatedAt !== undefined && during(file.updatedAt))))
    .sort((left, right) => left.createdAt - right.createdAt)
  const latest = new Map(
    made.map((file) => [
      file.name,
      {
        id: file.id,
        name: file.name,
        mediaType: file.mediaType || "application/octet-stream",
        size: file.size,
        updatedAt: file.updatedAt ?? file.createdAt,
      } satisfies PersonalAgentArtifact,
    ]),
  )
  return [...latest.values()]
}

function appOutputsOf(messages: readonly RunnerMessage[]): PersonalAgentArtifact[] {
  const apps = new Map<string, PersonalAgentArtifact>()
  for (const message of messages) {
    if (message.role !== "tool" || message.isError || !message.app) continue
    const id = `${STANDING_CHAT_APP_ID_PREFIX}${message.app.id}`
    apps.delete(id)
    apps.set(id, {
      id,
      name: message.app.title || "Artifact",
      mediaType: STANDING_CHAT_APP_MEDIA_TYPE,
      size: 0,
      ...(message.createdAt === undefined ? {} : { updatedAt: message.createdAt }),
    })
  }
  return [...apps.values()]
}

export function standingChatOutputs(
  turns: readonly TurnWindow[],
  messages: readonly RunnerMessage[],
  files: readonly RunnerSavedFile[],
): Map<string, PersonalAgentArtifact[]> {
  const messagesByTurn = new Map<string, RunnerMessage[]>()
  for (const message of messages) {
    if (!message.messageId) continue
    const list = messagesByTurn.get(message.messageId) ?? []
    list.push(message)
    messagesByTurn.set(message.messageId, list)
  }

  const byTurn = new Map<string, PersonalAgentArtifact[]>()
  for (const turn of turns) {
    const startedAt = turn.createdAt.getTime()
    const finishedAt = turn.status === "running" ? null : (turn.finishedAt?.getTime() ?? startedAt)
    const outputs = [
      ...fileOutputsOf(files, startedAt, finishedAt),
      ...appOutputsOf(messagesByTurn.get(turn.id) ?? []),
    ].slice(0, 50)
    if (outputs.length > 0) byTurn.set(turn.id, outputs)
  }
  return byTurn
}
