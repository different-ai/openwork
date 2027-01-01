import {
  checkpointSchema,
  advanceSlackRun,
  advanceSlackWatch,
  stopSlackStream,
  RemoteSessionUnavailableError,
  QUEUED_LINE,
  type Checkpoint,
} from "./run.js"
import { z } from "zod"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { organizationFeatureEnabled } from "../features.js"
import { env } from "../env.js"
import { cloudChatConfigured } from "../remote-sessions/chat-cell.js"
import { getCloudCodingApproval, getCloudCodingPullRequest } from "../cloud-coding/gateway/approvals.js"
import { markFeaturesUsed } from "../feature-usage.js"
import { appLogger } from "../observability/logger.js"
import { claimAgentSlackMention, settleAgentSlackTurn } from "../personal-agents/slack-channels.js"
import { openworkYourConnectionsUrl } from "../mcp/connection-navigation.js"
import { settleSlackChoice } from "./choice.js"
import {
  buildSlackEnvelope,
  buildSlackPrompt,
  isInvocation,
  slackWorkbotInstructions,
  SLACK_CHOICE_PRESSED,
  SlackApiError,
  slackClient,
  slackEventSchema,
  type SlackCall,
} from "./protocol.js"
import {
  openSlackRunnerEvents,
  slackRunnerForActor,
  slackRunnerAvailable,
  slackTurnModel,
  type SlackRunner,
  type SlackSessionSettings,
} from "./headless.js"
import { createLiveFeeds, type LiveFeedSource } from "./live.js"
import { slackComposeDefaults, slackRichEnabled } from "./rich-delivery.js"
import { createSlackEventLoop } from "./queue.js"
import {
  admitSlackRun,
  latestSlackContext,
  removeSlackIdentities,
  requireSlackLease,
  persistSlackCheckpoint,
  cancelSlackThread,
  checkpointEvent,
  claimSlackEvent,
  getInstallation,
  lockSlackThread,
  releaseSlackThread,
  resolveSlackActor,
  linkConnectedSlackMembers,
  revokeSlackInstallation,
  saveSlackSession,
  clearSlackSession,
  type EventRow,
  type InstallationRow,
  type SlackActor,
} from "./repository.js"
import { pruneSlackEvents, renewSlackLease, SlackLeaseLostError } from "./repository.js"

type WorkerDeps = {
  model?: typeof slackTurnModel
  rich?: (actor: SlackActor) => Promise<boolean>
  choice?: typeof settleSlackChoice
  slack: typeof slackClient
  runner: (actor: SlackActor) => SlackRunner
  live: LiveFeedSource
}

const defaultWorkerDeps: WorkerDeps = {
  slack: slackClient,
  runner: (actor) => slackRunnerForActor(actor),
  live: createLiveFeeds({ open: (sessionId, signal) => openSlackRunnerEvents(sessionId, signal) }),
}

function withSlackDisplayName(slack: SlackCall, displayName: string): SlackCall {
  return async (method, body) => {
    if (method !== "chat.postMessage") return slack(method, body)
    try {
      return await slack(method, { ...body, username: displayName })
    } catch (error) {
      if (error instanceof SlackApiError && (error.code === "missing_scope" || error.code === "not_allowed_token_type")) {
        const text = typeof body.text === "string" ? `*${displayName}*\n${body.text}` : undefined
        return slack(method, { ...body, ...(text !== undefined ? { text } : {}) })
      }
      throw error
    }
  }
}

function agentChannelSessionSettings(agentChannel: NonNullable<Checkpoint["agentChannel"]>, actor: SlackActor): SlackSessionSettings {
  const instructions = [
    `You are ${agentChannel.displayName}, an OpenWork organization agent answering a mention in a Slack channel.`,
    "Follow the organization rules and the agent brief below. Reply concisely and clearly in plain Slack markdown.",
    "Never claim a connector action completed unless a tool confirmed it, and never invent credentials or expose secrets.",
    ...(agentChannel.organizationRules ? ["", "Organization rules:", agentChannel.organizationRules] : []),
    "",
    "Agent brief:",
    agentChannel.brief,
  ].join("\n")
  return {
    instructions,
    reactions: false,
    tasks: false,
    computer: agentChannel.computer,
    mcpScopes: agentChannel.mcpScopes,
    agentChat: { owner: `agent-slack:${actor.organizationId}:${agentChannel.agentId}:${actor.memberId}` },
  }
}

function slackSessionSettings(workbot: boolean, driveFiles: boolean, answerReply: boolean, rich: boolean, computer: boolean, files: boolean): SlackSessionSettings {
  return workbot
    ? {
      instructions: [
        slackWorkbotInstructions({ driveFiles, answerReply, rich }),
        ...(files ? ["When asked to attach a generated file here, reuse its id from list_saved_files. For new files use save_file for text or the computer output directory for binary files. Search for slack_upload_files, then execute it with fileId only. Follow the confirmation instructions and reuse the same fileId after approval. Do not substitute a link, change sender or destination, or claim delivery without a Slack file receipt. Explain missing access, and label any download link as a fallback."] : []),
      ].join("\n"),
      reactions: true, tasks: true, computer, files,
    }
    : { instructions: "", reactions: false, tasks: false, computer }
}

function leasedRunner(runner: SlackRunner, event: EventRow): SlackRunner {
  return {
    create: async (input) => {
      await renewSlackLease(event)
      return runner.create(input)
    },
    send: async (input) => {
      await renewSlackLease(event)
      return runner.send(input)
    },
    read: async (input) => {
      await renewSlackLease(event)
      return runner.read(input)
    },
    stop: async (input) => {
      await renewSlackLease(event)
      return runner.stop(input)
    },
    background: async (input) => {
      await renewSlackLease(event)
      return runner.background(input)
    },
    turnText: async (input) => {
      await renewSlackLease(event)
      return runner.turnText(input)
    },
  }
}

async function answerWithoutRunner(event: EventRow, slack: SlackCall, invocation: boolean, cp: Checkpoint) {
  if (cp.channel) {
    try {
      await stopSlackStream(slack, { ...cp, finalStatus: "suspended" }, { chunks: [{ type: "markdown_text", text: "\n\nThis task stopped." }] })
    } catch {
    }
  } else if (invocation && event.status === "pending") {
    try {
      await slack("chat.postEphemeral", {
        channel: event.channelId,
        user: event.slackUserId,
        thread_ts: event.threadTs,
        text: "OpenWork can't answer in Slack on this deployment yet: it needs the OpenWork cloud runner. Ask your OpenWork admin to set it up.",
      })
    } catch {
    }
  }
  if (cp.agentChannel) await settleAgentSlackTurn(cp.agentChannel.turnId, { ok: false, error: "slack_runner_unavailable" })
  await releaseSlackThread(event)
  return checkpointEvent(event, { status: "done" })
}

export async function processSlackEvent(event: EventRow, suppliedDeps: WorkerDeps = defaultWorkerDeps) {
  await renewSlackLease(event)
  const deps: WorkerDeps = {
    slack: (token) => async (method, body) => {
      await renewSlackLease(event)
      return suppliedDeps.slack(token)(method, body)
    },
    runner: (actor) => {
      const runner = suppliedDeps.runner(actor)
      return leasedRunner({
        ...runner,
        send: (input) => runner.send({
          ...input,
          resolveModel: () => {
            if (!installation) throw new Error("model_access_unavailable")
            const { organizationId, userId, memberId } = actor
            return (suppliedDeps.model ?? slackTurnModel)({ organizationId, userId, memberId }, installation.model)
          },
        }),
      }, event)
    },
    live: suppliedDeps.live,
    rich: suppliedDeps.rich ?? ((actor) => slackRichEnabled(actor.organizationId, actor.userId)),
  }
  const richNow = async (actor: SlackActor) => (await deps.rich?.(actor)) === true
  const installation = await getInstallation(event.connectionId)
  const payload = slackEventSchema.parse(JSON.parse(event.payload))
  if (!installation?.botToken) {
    await releaseSlackThread(event)
    return checkpointEvent(event, { status: "done" })
  }
  const slack = deps.slack(installation.botToken)
  if (payload.type === SLACK_CHOICE_PRESSED) {
    const outcome = await (suppliedDeps.choice ?? settleSlackChoice)(installation, payload, undefined, event)
    appLogger.info("slack_choice_settled", { event_id: event.id, outcome })
    return checkpointEvent(event, { status: "done" })
  }
  if (payload.type === "app_uninstalled") {
    await revokeSlackInstallation(event.connectionId)
    return checkpointEvent(event, { status: "done" })
  }
  if (payload.type === "agent_session_stopped") {
    await cancelSlackThread(installation, payload, event)
    return checkpointEvent(event, { status: "done" })
  }
  if (payload.type === "tokens_revoked") {
    if (payload.tokens?.bot?.includes(installation.botUserId ?? "")) await revokeSlackInstallation(event.connectionId)
    else await removeSlackIdentities(event.connectionId, payload.tokens?.oauth ?? [])
    return checkpointEvent(event, { status: "done" })
  }
  if (payload.type === "app_home_opened") {
    if (payload.user && payload.tab === "home")
      await slack("views.publish", {
        user_id: payload.user,
        view: {
          type: "home",
          blocks: [
            {
              type: "section",
              text: {
                type: "mrkdwn",
                text: "Your own OpenWork assistant. Connect your Slack account, then mention @openwork or send a message here.",
              },
            },
            {
              type: "actions",
              elements: [
                {
                  type: "button",
                  action_id: "connect_openwork",
                  text: { type: "plain_text", text: "Connect OpenWork" },
                  url: openworkYourConnectionsUrl(event.connectionId),
                },
              ],
            },
          ],
        },
      })
    if (payload.channel && payload.tab === "messages")
      await slack("assistant.threads.setSuggestedPrompts", {
        channel_id: payload.channel,
        prompts: [
          { title: "Connect my OpenWork", message: "Connect my OpenWork" },
          { title: "Summarize this channel", message: "Summarize this channel" },
          { title: "What did I miss today?", message: "What did I miss today?" },
          { title: "Draft a reply", message: "Draft a reply to this thread" },
        ],
      })
    return checkpointEvent(event, { status: "done" })
  }
  if (payload.type === "app_context_changed") return checkpointEvent(event, { status: "context" })
  if (payload.type === "agent_session_title_changed") return checkpointEvent(event, { status: "done" })
  const cp = checkpointSchema.parse(event.checkpoint ? JSON.parse(event.checkpoint) : {})
  if (event.status === "watching") return watchSlackEvent(event, installation, slack, deps, cp, richNow)
  if ((event.status === "pending" || event.status === "awaiting_link") && payload.type === "app_mention" && installation.teamId && isInvocation(payload)
    && !cp.agentChannel
    && await organizationFeatureEnabled(installation.organizationId, "personalAgents")) {
    const speaker = {
      organizationId: installation.organizationId,
      connectionId: installation.connectionId,
      teamId: installation.teamId,
      channelId: event.channelId,
      slackUserId: event.slackUserId,
      eventId: event.id,
      messageText: payload.text ?? "",
    }
    let mention = await claimAgentSlackMention(speaker, async (tx) => { await requireSlackLease(tx, event) })
    if (mention.claimed && mention.outcome === "unknown_speaker" && installation.enabled && (await linkConnectedSlackMembers(installation, deps.slack)) > 0)
      mention = await claimAgentSlackMention(speaker, async (tx) => { await requireSlackLease(tx, event) })
    if (mention.claimed && mention.outcome !== "accepted") {
      if (installation.enabled) {
        try {
          await slack("chat.postEphemeral", { channel: event.channelId, user: event.slackUserId, thread_ts: event.threadTs, text: mention.text })
        } catch {
        }
      }
      await releaseSlackThread(event)
      return checkpointEvent(event, { status: "done" })
    }
    if (mention.claimed && mention.outcome === "accepted") {
      cp.agentChannel = {
        agentId: mention.agentId,
        agentName: mention.agentName,
        displayName: mention.displayName,
        turnId: mention.turnId,
        brief: mention.brief,
        organizationRules: mention.organizationRules,
        computer: mention.computer,
        mcpScopes: mention.mcpScopes,
      }
      await persistSlackCheckpoint(event, cp)
    }
  }
  const activeSlack = cp.agentChannel ? withSlackDisplayName(slack, cp.agentChannel.displayName) : slack
  if (!slackRunnerAvailable()) return answerWithoutRunner(event, slack, isInvocation(payload), cp)
  const continuation = cp.cloudCodingContinuation
  const actorForContinuation = continuation ? await resolveSlackActor(installation, event.slackUserId) : null
  if (continuation && (!actorForContinuation || actorForContinuation.memberId !== continuation.memberId)) {
    await releaseSlackThread(event)
    return checkpointEvent(event, { status: "done" })
  }
  let actor = actorForContinuation ?? await resolveSlackActor(installation, event.slackUserId)
  if (!actor && event.status !== "running" && installation.enabled && (await linkConnectedSlackMembers(installation, deps.slack)) > 0)
    actor = await resolveSlackActor(installation, event.slackUserId)
  if (!actor || cp.webReview) {
    if (event.status === "running" || !installation.enabled) {
      if (cp.channel) {
        try {
          await stopSlackStream(slack, { ...cp, finalStatus: "suspended" })
        } catch {
        }
      }
      if (cp.agentChannel) await settleAgentSlackTurn(cp.agentChannel.turnId, { ok: false, error: "slack_actor_unavailable" })
      await releaseSlackThread(event)
      return checkpointEvent(event, { status: "done" })
    }
    const review = env.gatewayOrigin && env.openworkWebEnabled && cloudChatConfigured()
      && payload.type === "message" && payload.channel_type === "im" && isInvocation(payload)
      && /^D[A-Z0-9]+$/.test(event.channelId) && !installation.shadowMode
      && await organizationFeatureEnabled(installation.organizationId, "cloudChats")
      && await organizationFeatureEnabled(installation.organizationId, "chatAndProjects")
    if (cp.webReview && !review) return checkpointEvent(event, { status: "expired" })
    if (review && !cp.webReview) await persistSlackCheckpoint(event, { ...cp, webReview: true })
    const prompt = review
      ? "Connect your Slack account and review this request in OpenWork. You decide when to send it and whether to share the answer here."
      : "I work as you, with the apps and skills you have in OpenWork. Connect your Slack account once to continue. Your workspace must give you access to this connection."
    await slack("chat.postEphemeral", {
      channel: event.channelId,
      user: event.slackUserId,
      thread_ts: event.threadTs,
      text: prompt,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: prompt,
          },
        },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              text: { type: "plain_text", text: review ? "Review in OpenWork" : "Connect OpenWork" },
              url: review ? `${env.gatewayOrigin}/#slack_review=${event.id}` : openworkYourConnectionsUrl(event.connectionId),
              action_id: "connect_openwork",
            },
          ],
        },
      ],
    })
    return checkpointEvent(event, { status: review ? "web_review" : "awaiting_link" })
  }
  const { thread, busy } = await lockSlackThread(event, actor)
  if (!thread) {
    if (busy && !continuation && !cp.queuedNoticeShown) {
      const notice = { channel: event.channelId, thread_ts: event.threadTs, text: QUEUED_LINE }
      const privateReply = installation.shadowMode || /(^|\s)--private(?=\s|$)/.test(payload.text ?? "")
      if (privateReply && payload.channel_type !== "im")
        await slack("chat.postEphemeral", { ...notice, user: event.slackUserId })
      else await slack("chat.postMessage", notice)
      return checkpointEvent(event, { checkpoint: JSON.stringify({ ...cp, queuedNoticeShown: true }) }, 2_000)
    }
    return checkpointEvent(event, {}, 2_000)
  }
  const runner = deps.runner(actor)
  if (event.cancelled) {
    if (cp.sessionId && cp.phase !== "create") await runner.stop({ sessionId: cp.sessionId, messageId: `msg_${event.id}` })
    if (cp.channel)
      await stopSlackStream(slack, { ...cp, finalStatus: "suspended" }, { chunks: [{ type: "markdown_text", text: "\n\nStopped." }] })
    if (cp.agentChannel) await settleAgentSlackTurn(cp.agentChannel.turnId, { ok: false, error: "stopped_by_user" })
    await releaseSlackThread(event)
    return checkpointEvent(event, { status: "done" })
  }
  if (cp.phase === "create" && !cp.prompt) {
    if (!(await admitSlackRun(event, installation))) {
      await slack("chat.postEphemeral", {
        channel: event.channelId,
        user: event.slackUserId,
        text: "OpenWork Slack has paused new requests because of a usage limit or repeated service failures. Please try again later.",
      })
      if (cp.agentChannel) await settleAgentSlackTurn(cp.agentChannel.turnId, { ok: false, error: "slack_admission_denied" })
      await releaseSlackThread(event)
      return checkpointEvent(event, { status: "done" })
    }
    const identity = await deps.slack(actor.userToken)("auth.test", {})
    if (identity.user_id !== event.slackUserId || identity.team_id !== event.teamId || identity.bot_id)
      throw new Error("slack_actor_mismatch")
    cp.startedAt ??= Date.now()
    cp.live = cp.agentChannel ? false : installation.progressUpdates
    cp.workbot = true
    cp.driveFiles = !cp.agentChannel
    cp.answerReply = true
    cp.rich = cp.agentChannel ? false : await richNow(actor)
    if (cp.rich) markFeaturesUsed({ organizationId: actor.organizationId, memberId: actor.memberId, keys: ["slackRichMessages"] })
    cp.recipientUserId = event.slackUserId
    cp.recipientTeamId = event.teamId
    cp.privateReply =
      payload.channel_type === "im" || installation.shadowMode || /(^|\s)--private(?=\s|$)/.test(payload.text ?? "")
    cp.channel ??= event.channelId
    cp.threadTs ??= event.threadTs
    if (cp.privateReply && payload.channel_type !== "im" && cp.channel === event.channelId) {
      const dm = z
        .object({ channel: z.object({ id: z.string() }) })
        .parse(await slack("conversations.open", { users: event.slackUserId }))
      const root = z
        .object({ ts: z.string() })
        .parse(await activeSlack("chat.postMessage", { channel: dm.channel.id, text: "Your private OpenWork reply" }))
      cp.channel = dm.channel.id
      cp.threadTs = root.ts
    }
    cp.reactTo =
      payload.ts && (!cp.privateReply || payload.channel_type === "im") ? { channel: event.channelId, ts: payload.ts } : undefined
    await slack("agents.sessions.setStatus", {
      channel_id: cp.channel,
      thread_ts: cp.threadTs,
      status: "processing",
      initiator_user_id: event.slackUserId,
      title: cp.agentChannel ? cp.agentChannel.displayName : "OpenWork task",
    })
    await persistSlackCheckpoint(event, cp)
    let context: unknown = { unavailable: true, instruction: "Read the relevant thread using your Slack connection." }
    if (cp.agentChannel) {
      try {
        context = await slack("conversations.replies", {
          channel: event.channelId,
          ts: event.threadTs,
          limit: 30,
        })
      } catch {
        try {
          context = await deps.slack(actor.userToken)("conversations.replies", {
            channel: event.channelId,
            ts: event.threadTs,
            limit: 30,
          })
        } catch {
        }
      }
    } else {
      try {
        context = await deps.slack(actor.userToken)("conversations.replies", {
          channel: event.channelId,
          ts: event.threadTs,
          limit: 30,
        })
      } catch {
      }
    }
    if (!payload.app_context) {
      const latest = await latestSlackContext(event)
      if (latest) payload.app_context = slackEventSchema.parse(JSON.parse(latest)).app_context
    }
    const request = {
      event: payload,
      teamId: event.teamId,
      botUserId: installation.botUserId ?? "",
      context,
      privateReply: cp.privateReply,
    }
    cp.prompt = cp.workbot ? buildSlackEnvelope(request) : buildSlackPrompt(request)
    cp.sessionId = thread.sessionId ?? undefined
    await checkpointEvent(event, { status: "running", checkpoint: JSON.stringify(cp) })
    return
  }
  cp.sessionId ??= thread.sessionId ?? undefined
  const computer = await organizationFeatureEnabled(actor.organizationId, "cloudCoding", { userId: actor.userId })
  if (continuation && cp.phase === "send") {
    const approvalId = continuation.approvalId
    const approval = isDenTypeId("cloudCodingPushApproval", approvalId)
      ? await getCloudCodingApproval({ organizationId: actor.organizationId, memberId: actor.memberId }, approvalId) : null
    if (!computer || !cp.sessionId || cp.sessionId !== thread.sessionId || approval?.status !== "approved" || await getCloudCodingPullRequest(approval.id)) {
      await releaseSlackThread(event)
      return checkpointEvent(event, { status: "done" })
    }
  }
  const result = await advanceSlackRun({
    checkpoint: cp,
    slack: activeSlack,
    runner,
    messageId: `msg_${event.id}`,
    saveSession: async (sessionId) => {
      await renewSlackLease(event)
      await saveSlackSession(thread.id, sessionId)
    },
    clearSession: async () => {
      await renewSlackLease(event)
      await clearSlackSession(thread.id)
    },
    persist: (checkpoint) => persistSlackCheckpoint(event, checkpoint),
    title: cp.agentChannel
      ? `${cp.agentChannel.displayName} · ${event.channelId}`
      : `${event.channelId} · ${(payload.text ?? "Task").slice(0, 85)}`,
    settings: cp.agentChannel
      ? agentChannelSessionSettings(cp.agentChannel, actor)
      : slackSessionSettings(cp.workbot, cp.driveFiles, cp.answerReply, cp.rich, computer,
        await organizationFeatureEnabled(actor.organizationId, "slackFileUploads", { userId: actor.userId })),
    ...(cp.workbot ? { live: deps.live } : {}),
    ...(cp.rich && cp.phase === "finish" && (await richNow(actor)) ? { richOptions: slackComposeDefaults() } : {}),
    renew: () => renewSlackLease(event),
    log: (message, fields) => appLogger.warn(message, { event_id: event.id, ...fields }),
  })
  const { runnerError } = result.checkpoint
  if (result.done) {
    if (cp.agentChannel) {
      await settleAgentSlackTurn(cp.agentChannel.turnId, runnerError !== undefined
        ? { ok: false, error: runnerError }
        : { ok: true, reply: result.checkpoint.answerText ?? result.checkpoint.sentText })
    }
    await releaseSlackThread(event)
  }
  await checkpointEvent(
    event,
    {
      status: result.done ? (result.watch ? "watching" : "done") : "running",
      checkpoint: JSON.stringify(result.checkpoint),
    },
    result.delayMs,
  )
  if (result.done)
    appLogger.info("slack_assistant_completed", {
      event_id: event.id,
      elapsed_ms: Date.now() - event.createdAt.getTime(),
      ...(runnerError !== undefined ? { runner_error: runnerError } : {}),
    })
}

async function watchSlackEvent(event: EventRow, installation: InstallationRow, slack: SlackCall, deps: WorkerDeps, cp: Checkpoint, richNow: (actor: SlackActor) => Promise<boolean>) {
  const stop = () => checkpointEvent(event, { status: "done" })
  if (event.cancelled || !installation.enabled || !slackRunnerAvailable()) return stop()
  const actor = await resolveSlackActor(installation, event.slackUserId)
  if (!actor) return stop()
  const result = await advanceSlackWatch({
    checkpoint: cp,
    runner: deps.runner(actor),
    slack,
    messageId: `msg_${event.id}`,
    persist: (checkpoint) => persistSlackCheckpoint(event, checkpoint),
    ...(cp.rich && (await richNow(actor)) ? { richOptions: slackComposeDefaults() } : {}),
    log: (message, fields) => appLogger.warn(message, { event_id: event.id, ...fields }),
  })
  await checkpointEvent(
    event,
    { status: result.done ? "done" : "watching", checkpoint: JSON.stringify(result.checkpoint) },
    result.delayMs,
  )
}

function slackFailureText(runnerError?: string): string {
  switch (runnerError) {
    case "slack_model_budget_exhausted":
      return "This request reached the spending limit for the selected Slack model. Ask your OpenWork admin about the limit."
    case "slack_model_preference_blocked":
      return "No configured Slack model is available for this request. Ask your OpenWork admin to check Slack model access."
    case "slack_model_preference_unverified":
      return "OpenWork couldn't verify the Slack model or its spending limit. Try again in a moment."
    default:
      return "This task stopped. Try again in a moment."
  }
}

export async function handleSlackEventFailure(event: EventRow, error: unknown, deps = defaultWorkerDeps) {
  if (error instanceof SlackLeaseLostError) return
  if (event.status === "watching") {
    appLogger.warn("slack_assistant_watch_failed", {
      event_id: event.id,
      code: error instanceof SlackApiError ? error.code : "worker_error",
    })
    const retryMs = error instanceof SlackApiError && error.retryAfterMs ? error.retryAfterMs : 30_000
    await checkpointEvent(event, event.attempts < 20 ? { attempts: event.attempts + 1 } : { status: "done" }, retryMs)
    return
  }
  const stopped = error instanceof SlackApiError && error.code === "stopped_by_user"
  const permanent =
    error instanceof RemoteSessionUnavailableError ||
    (error instanceof SlackApiError &&
      ["invalid_auth", "token_revoked", "account_inactive", "missing_scope", "channel_not_found"].includes(error.code))
  if (!stopped && !permanent && event.attempts < 20) {
    await checkpointEvent(
      event,
      { attempts: event.attempts + 1 },
      error instanceof SlackApiError && error.retryAfterMs ? error.retryAfterMs : 10_000,
    )
    return
  }
  const code = error instanceof SlackApiError
    ? error.code
    : error instanceof RemoteSessionUnavailableError
      ? "remote_session_unavailable"
      : "worker_error"
  const runnerError = error instanceof RemoteSessionUnavailableError ? error.runnerError : undefined
  if (!stopped)
    appLogger.warn("slack_assistant_failed", {
      event_id: event.id,
      attempts: event.attempts,
      code,
      ...(runnerError ? { runner_error: runnerError } : {}),
      elapsed_ms: Date.now() - event.createdAt.getTime(),
    })
  await renewSlackLease(event)
  const installation = await getInstallation(event.connectionId)
  const cp = checkpointSchema.parse(event.checkpoint ? JSON.parse(event.checkpoint) : {})
  if (cp.agentChannel) await settleAgentSlackTurn(cp.agentChannel.turnId, { ok: false, error: stopped ? code : cp.runnerError ?? runnerError ?? code })
  if (installation) {
    const actor = await resolveSlackActor(installation, event.slackUserId)
    if (actor && cp.sessionId) {
      await renewSlackLease(event)
      try {
        await deps.runner(actor).stop({ sessionId: cp.sessionId, messageId: `msg_${event.id}` })
      } catch {
      }
    }
    if (installation.botToken && cp.channel) {
      try {
        await stopSlackStream(
          deps.slack(installation.botToken),
          { ...cp, finalStatus: "suspended" },
          {
            chunks: [
              {
                type: "markdown_text",
                text: `\n\n${slackFailureText(cp.runnerError ?? runnerError)}`,
              },
            ],
          },
        )
      } catch {
      }
    }
  }
  await releaseSlackThread(event)
  await checkpointEvent(event, { status: stopped ? "done" : "failed" })
}

export function startSlackAssistantWorker() {
  if (process.env.DEN_SLACK_ASSISTANT_WORKER_ENABLED === "false") return async () => {}
  let stopped = false
  const loop = createSlackEventLoop({
    claim: claimSlackEvent,
    prune: pruneSlackEvents,
    process: async (event: EventRow) => {
      try {
        await processSlackEvent(event)
      } catch (error) {
        appLogger.warn("slack_assistant_event_failed", {
          event_id: event.id,
          attempt: event.attempts,
          code: error instanceof SlackApiError ? error.code : "worker_error",
        })
        await handleSlackEventFailure(event, error).catch(() => appLogger.warn("slack_assistant_queue_unavailable", {}))
      }
    },
  })
  const timer = setInterval(() => {
    if (stopped) return
    void loop.tick().catch(() => appLogger.warn("slack_assistant_queue_unavailable", {}))
  }, 1_000)
  timer.unref()
  return async () => {
    stopped = true
    clearInterval(timer)
  }
}
