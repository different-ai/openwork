import { z } from "zod"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { createHeadlessRunnerClient, defaultHeadlessRunnerDeps } from "../headless-runner/client.js"
import { slackRunOrigin } from "../slack-assistant/desktop-handoff.js"
import { slackClient, slackEventSchema } from "../slack-assistant/protocol.js"
import { getInstallation } from "../slack-assistant/repository.js"
import { checkFixedWindowRateLimit } from "../utils/rate-limit.js"
import { resolveSlackUploadAccess } from "./access.js"
import { attachThreadFile } from "./thread-file.js"
import { uploadFilesToSlack } from "./transport.js"

const inputSchema = z.object({ fileId: z.string().min(1).max(200) }).strict()
type Run = { organizationId: DenTypeId<"organization">; userId: string; runTokenId: string; orgMembershipId: DenTypeId<"member"> }

export async function slackFileThread(run: Run) {
  const origin = await slackRunOrigin(run)
  const cp = origin?.checkpoint
  if (!origin || !cp?.sessionId || cp.agentChannel || origin.event.cancelled || !cp.channel || !cp.threadTs) return null
  const { event } = origin
  if (cp.channel !== event.channelId || cp.threadTs !== event.threadTs || (cp.privateReply && !cp.channel.startsWith("D"))) return null
  const installation = await getInstallation(event.connectionId)
  if (!installation?.enabled || installation.teamId !== event.teamId || installation.organizationId !== run.organizationId) return null
  const payload = slackEventSchema.parse(JSON.parse(event.payload))
  if (payload.user !== event.slackUserId) return null
  return { sessionId: cp.sessionId, teamId: event.teamId, slackUserId: event.slackUserId, channelId: event.channelId,
    threadTs: event.threadTs, request: (payload.text ?? "").replaceAll(`<@${installation.botUserId}>`, "").trim(), connectionId: event.connectionId }
}

export async function uploadThreadFile(run: Run, body: unknown) {
  const input = inputSchema.safeParse(body)
  if (!input.success) return { uploaded: false, error: "invalid_file", message: "Pass only fileId from list_saved_files. The thread is selected automatically." }
  const thread = await slackFileThread(run)
  const runner = defaultHeadlessRunnerDeps(process.env, { memberId: run.orgMembershipId })
  if (!thread || !runner) return { uploaded: false, error: "no_thread", message: "This request has no eligible Slack thread. Nothing was uploaded." }
  const access = await resolveSlackUploadAccess({ organizationId: run.organizationId, userId: run.userId, orgMembershipId: run.orgMembershipId, connectionId: thread.connectionId })
  if (!access.ok) return { uploaded: false, ...access.body }
  const client = createHeadlessRunnerClient(runner)
  return attachThreadFile(thread, input.data.fileId, {
    identity: () => slackClient(access.token, fetch, access.apiBaseUrl)("auth.test", {}),
    list: async (session) => {
      const files = await client.listFiles(session)
      return files.ok ? files.value : []
    },
    download: (session, id) => client.downloadFile(session, id),
    claim: async (key) => await checkFixedWindowRateLimit(key, 1, 86_400_000, Date.now()) === null,
    upload: (file, destination) => uploadFilesToSlack({ ...destination, token: access.token, apiBaseUrl: access.apiBaseUrl, files: [file] }),
  })
}
