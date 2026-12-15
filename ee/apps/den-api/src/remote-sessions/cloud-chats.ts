import { cloudChatListSchema, cloudChatSchema, type CloudChat } from "@openwork/types/den/remote-sessions"
import type { RemoteSessionExecuteDeps, RemoteSessionExecuteInput } from "../mcp/remote-session-capabilities.js"
import { OPENWORK_WEB_ACCESS_REQUIRED_CODE, OPENWORK_WEB_ACCESS_REQUIRED_MESSAGE } from "../openwork-web-access-error.js"

type Dependencies = Pick<RemoteSessionExecuteDeps, "getOpenWorkWebAccess" | "resolveRuntime" | "createClient">
type Scope = Pick<RemoteSessionExecuteInput, "organizationId" | "userId" | "signal">
type Operation = { kind: "list"; cursor?: string } | { kind: "create"; chat: CloudChat }

type Result =
  | { status: 200; payload: CloudChat | { chats: CloudChat[]; nextCursor: string | null } }
  | { status: 403 | 409 | 503; payload: { error: string; message: string; retryable?: boolean } }

export async function cloudChatOperation(scope: Scope, operation: Operation, deps: Dependencies): Promise<Result> {
  const { organizationId, userId, signal } = scope
  const access = await deps.getOpenWorkWebAccess(organizationId, { userId })
  if (!access.hasAccess) return { status: 403, payload: { error: OPENWORK_WEB_ACCESS_REQUIRED_CODE, message: OPENWORK_WEB_ACCESS_REQUIRED_MESSAGE } }
  signal?.throwIfAborted()
  const runtime = await deps.resolveRuntime({ organizationId, userId, provisionIfMissing: false })
  if (!runtime.ok) {
    return { status: runtime.retryable ? 503 : 409, payload: { error: runtime.error, message: runtime.message, retryable: runtime.retryable } }
  }
  try {
    const client = deps.createClient(runtime.runtime)
    if (operation.kind === "list") {
      if (!client.listRootThreads) return unsupported()
      const page = await client.listRootThreads({ cursor: operation.cursor, signal })
      if (page.nextCursor && page.nextCursor === operation.cursor) throw new Error("Cloud chat cursor did not advance")
      return { status: 200, payload: cloudChatListSchema.parse(page) }
    }
    const { sessionId, title } = operation.chat
    const thread = await client.createThread({ id: sessionId, title, signal })
    if (thread.id !== sessionId || thread.workspaceId !== runtime.runtime.workspaceId) throw new Error("Cloud chat identity mismatch")
    return { status: 200, payload: cloudChatSchema.parse({ sessionId, title: thread.title || title }) }
  } catch (error) {
    if (signal?.aborted) throw error
    const code = error instanceof Error && "code" in error ? error.code : null
    if (code === "engine_not_supported" || code === "invalid_payload") return unsupported()
    if (code === "model_required" || code === "model_access_lost") {
      return { status: 409, payload: { error: code, message: "The Cloud chat model is not available on this deployment." } }
    }
    return { status: 503, payload: { error: "cloud_chat_unavailable", message: "Couldn’t reach your Cloud chats. Try again.", retryable: true } }
  }
}

function unsupported(): Result {
  return { status: 409, payload: { error: "engine_not_supported", message: "This deployment does not support Cloud chats." } }
}
