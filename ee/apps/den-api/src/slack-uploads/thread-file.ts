import { createHash } from "node:crypto"
import { SLACK_UPLOAD_MAX_BYTES, type SlackUploadFile, type SlackUploadResult } from "./contract.js"
import { slackUploadFailureResponse } from "./responses.js"

type Thread = { teamId: string; slackUserId: string; sessionId: string; channelId: string; threadTs: string; request: string }
type FileInfo = { id: string; source: "agent" | "user"; name: string; size: number; mediaType: string }
export type ThreadFileDeps = {
  list: (session: string) => Promise<FileInfo[]>
  download: (session: string, id: string) => Promise<Response | null>
  identity: () => Promise<Record<string, unknown>>
  claim: (key: string) => Promise<boolean>
  upload: (file: SlackUploadFile, destination: Pick<Thread, "channelId" | "threadTs">) => Promise<SlackUploadResult>
}

export async function attachThreadFile(thread: Thread, id: string, deps: ThreadFileDeps) {
  const { teamId, slackUserId, channelId, threadTs, sessionId } = thread
  const identity = await deps.identity()
  if (identity.team_id !== teamId || identity.user_id !== slackUserId || identity.bot_id) {
    return { uploaded: false, error: "identity_mismatch", message: "Reconnect your own Slack account for this workspace." }
  }
  const entry = (await deps.list(sessionId)).find((file) => file.id === id && file.source === "agent")
  if (!entry || !entry.name.trim() || /[\x00-\x1f/\\]/.test(entry.name)) {
    return { uploaded: false, error: "file_missing", message: "Choose a generated file from list_saved_files in this conversation." }
  }
  if (entry.size < 1 || entry.size > SLACK_UPLOAD_MAX_BYTES) {
    return { uploaded: false, error: "file_size", message: "Choose a nonempty file up to 4 MB." }
  }
  const response = await deps.download(sessionId, id)
  if (!response?.ok) return { uploaded: false, error: "file_unavailable", message: "The saved file could not be opened." }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length !== entry.size) return { uploaded: false, error: "file_changed", message: "Check the updated file first." }
  const hash = createHash("sha256").update(JSON.stringify([sessionId, teamId, slackUserId, channelId, threadTs, entry.name])).update(bytes).digest("hex")
  const confirmation = "Attach file " + hash.slice(0, 16)
  if (thread.request.trim() !== confirmation) {
    return { uploaded: false, confirmation, fileName: entry.name, size: entry.size, error: "approval_required",
      message: "Ask the requester to confirm sharing this named file as themselves in this thread. Show its name and size and offer the exact confirmation as a choice alongside Cancel, or have them reply with it. When confirmed call again with this same fileId." }
  }
  if (!await deps.claim("slack:thread-file:" + hash)) {
    return { uploaded: false, error: "already_attempted", message: "This upload was already attempted. Check the thread before reporting delivery. Do not send again." }
  }
  const result = await deps.upload({ name: entry.name, contentType: entry.mediaType, bytes }, { channelId, threadTs })
  if (!result.ok) return { uploaded: false, ...slackUploadFailureResponse(result, 1).body }
  return { uploaded: true, channelId, threadTs, files: result.files }
}
