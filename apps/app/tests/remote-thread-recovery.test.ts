import { expect, jest, test } from "bun:test"
import type { RemoteSessionThreadStatus } from "@openwork/types/automations"
import type { UIMessage } from "ai"
import { createSessionDraftStore, cloudSessionDraftScope } from "../src/react-app/domains/session/sync/draft-store"
import {
  REMOTE_THREAD_FOLLOW_MAX_MS,
  remoteThreadNeedsStatus,
  remoteThreadWorkingSessionIds,
  selectRemoteThreadKeysToCheck,
  useRemoteThreadStore,
  type RemoteAnswerAttempt,
  type RemoteThreadEntry,
} from "../src/react-app/domains/session/remote-threads/remote-thread-store"
import { remoteSessionRouteId } from "../src/lib/remote-session-route"
import { mergeRemoteThreadStart, remoteThreadActivitiesFromToolPart } from "../src/lib/remote-session-thread"
import { remoteTailIsStale } from "../src/react-app/domains/session/remote-threads/use-remote-thread-conversation"
import { conversationRemoteTasks, selectComposerRemoteTasks } from "../src/react-app/domains/session/surface/composer/composer-subagent-tracker"
import {
  clearRemoteFollowUpDraftMessageId,
  remoteFollowUpDraftMessageId,
} from "../src/react-app/domains/session/remote-threads/remote-draft-message-id"

function makeEntry(overrides: Partial<RemoteThreadEntry> & { id: string }): RemoteThreadEntry {
  const now = overrides.firstSeenAt ?? 10_000
  return {
    start: {
      key: `command:${overrides.id}`,
      ref: { commandId: overrides.id },
      toolCallId: `call_${overrides.id}`,
      title: `Task ${overrides.id}`,
      prompt: null,
      target: "desktop",
      sessionId: null,
      workspaceId: null,
      computerId: null,
    },
    organizationId: overrides.organizationId ?? "org_a",
    version: overrides.version ?? null,
    status: overrides.status ?? null,
    stale: overrides.stale ?? false,
    checkedAt: overrides.checkedAt ?? null,
    activeSince: overrides.activeSince ?? now,
    firstSeenAt: now,
    followedUpAt: overrides.followedUpAt ?? null,
    followUpVersion: overrides.followUpVersion ?? null,
    revivedAt: overrides.revivedAt ?? null,
    owners: overrides.owners ?? {},
    viewers: overrides.viewers ?? 1,
    lastViewedAt: overrides.lastViewedAt ?? now,
  }
}

const owner = { workspaceId: "ws_parent", sessionId: "ses_parent" }
function threadWithStatus(state: RemoteSessionThreadStatus["state"]) {
  return makeEntry({
    id: "rsc_attention", owners: { parent: owner }, checkedAt: 1000,
    status: {
      ref: "rsc_attention", changed: true, version: "v1", target: "desktop", state,
      waitingFor: state === "waiting" ? "question" : null, title: "Review notes", computerId: null,
      computerLabel: null, sessionId: "ses_remote", workspaceId: "ws_remote", messageCount: null,
      preview: null, error: null, observedAt: 1000,
    },
  })
}

test("remote work follows parent session IDs even if bound workspace IDs are missing or differ", () => {
  const running = threadWithStatus("running")
  if (!running.status) throw new Error("missing fixture status")
  const store = useRemoteThreadStore.getState()
  const bound = { title: "Review notes", prompt: null, target: running.status.target, status: running.status, activeSince: 500, updatedAt: 1000, tailUpdatedAt: null }
  try {
    store.applyBoundSessions("org_a", [
      { ...bound, threadKey: "command:missing", commandId: "missing", parentSessionId: "ses_missing_workspace", parentWorkspaceId: null },
      { ...bound, threadKey: "command:alias", commandId: "alias", parentSessionId: owner.sessionId, parentWorkspaceId: "ws_alias" },
    ], { checkedAt: 1000 })
    const foreign = { ...running, organizationId: "org_b", owners: { foreign: { workspaceId: "ws_foreign", sessionId: "ses_foreign" } } }
    const threads = { ...useRemoteThreadStore.getState().threads, foreign }
    expect(remoteThreadWorkingSessionIds(threads, "org_a", 1000)).toEqual(new Set([owner.sessionId, "ses_missing_workspace"]))
    expect(remoteThreadWorkingSessionIds({ done: threadWithStatus("idle"), failed: threadWithStatus("error") }, "org_a").size).toBe(0)
  } finally {
    store.clearAll()
  }
})

test("unviewed work stops counting when polling ends, even if the last status was stale and running", () => {
  const now = 1_000_000
  const running = { ...threadWithStatus("running"), viewers: 0, lastViewedAt: now - 15 * 60_000 - 1, stale: true }
  expect(remoteThreadWorkingSessionIds({ running }, "org_a", now).size).toBe(0)
  expect(remoteThreadWorkingSessionIds({ running: { ...running, lastViewedAt: now } }, "org_a", now)).toEqual(new Set([owner.sessionId]))
  const tooOld = { ...running, activeSince: 0, lastViewedAt: REMOTE_THREAD_FOLLOW_MAX_MS }
  expect(remoteThreadWorkingSessionIds({ tooOld }, "org_a", REMOTE_THREAD_FOLLOW_MAX_MS).size).toBe(0)
  expect(remoteThreadWorkingSessionIds({ running }, "org_a", now, true).size).toBe(0)
  expect(remoteThreadWorkingSessionIds({ running: { ...running, streamCovered: true } }, "org_a", now, true)).toEqual(new Set([owner.sessionId]))
})

test("the polling deadline notifies subscribers even when no more remote status arrives", () => {
  const store = useRemoteThreadStore.getState()
  store.clearAll()
  jest.useFakeTimers()
  const now = Date.now()
  const entry = { ...threadWithStatus("running"), viewers: 0, activeSince: now, lastViewedAt: now }
  const seen: number[] = []
  const unsubscribe = useRemoteThreadStore.subscribe((state) => seen.push(remoteThreadWorkingSessionIds(state.threads, "org_a").size))
  try {
    useRemoteThreadStore.setState({ threads: { [entry.start.key]: entry } })
    jest.advanceTimersByTime(15 * 60_000)
    expect(seen).toEqual([1, 0])
  } finally {
    unsubscribe()
    store.clearAll()
    jest.useRealTimers()
  }
})

test("a waiting remote thread is working only while an optimistic answer is in flight", () => {
  const waiting = threadWithStatus("waiting")
  const answerAttempt: RemoteAnswerAttempt = {
    answer: { kind: "question", requestId: "question", answers: [["Yes"]] },
    phase: "sending", failure: null, startedAt: 1000, settledAt: null,
  }
  expect(remoteThreadWorkingSessionIds({ waiting }, "org_a", 1000).size).toBe(0)
  expect(remoteThreadWorkingSessionIds({ sending: { ...waiting, answerAttempt } }, "org_a", 1000)).toEqual(new Set([owner.sessionId]))
  const sentAttempt: RemoteAnswerAttempt = { ...answerAttempt, phase: "sent", settledAt: 2000 }
  const sent = { ...waiting, answerAttempt: sentAttempt }
  expect(remoteThreadWorkingSessionIds({ sent }, "org_a", 2000)).toEqual(new Set([owner.sessionId]))
  expect(remoteThreadWorkingSessionIds({ sent }, "org_a", 17_000).size).toBe(0)
})

test("a follow-up without a new remote turn does not create a sidebar busy-to-idle transition", () => {
  const store = useRemoteThreadStore.getState()
  store.clearAll()
  jest.useFakeTimers()
  const entry = { ...threadWithStatus("idle"), version: "v1" }
  useRemoteThreadStore.setState({ threads: { [entry.start.key]: entry } })
  try {
    store.followedUp(entry.start.key)
    expect(remoteThreadWorkingSessionIds(useRemoteThreadStore.getState().threads, "org_a").size).toBe(0)
    jest.advanceTimersByTime(90_000)
    expect(useRemoteThreadStore.getState().threads[entry.start.key]?.followUpVersion).toBe("v1")
    expect(remoteThreadWorkingSessionIds(useRemoteThreadStore.getState().threads, "org_a").size).toBe(0)
  } finally {
    store.clearAll()
    jest.useRealTimers()
  }
})

test("opening an old remote task can resolve its session without polling it in the background", () => {
  const now = REMOTE_THREAD_FOLLOW_MAX_MS + 1000
  const entry = makeEntry({ id: "rsc_old", activeSince: 100, firstSeenAt: now, viewers: 1 })
  expect(remoteThreadNeedsStatus(entry, "org_a", now)).toBe(true)
  expect(remoteThreadNeedsStatus({ ...entry, viewers: 0 }, "org_a", now)).toBe(false)
  expect(remoteThreadNeedsStatus(entry, "org_b", now)).toBe(false)
})

test("switching organization resets a watched remote thread entry instead of stranding it", () => {
  const start = makeEntry({ id: "rsc_switch" }).start
  const stopA = useRemoteThreadStore.getState().watch(start, {
    owner: { workspaceId: "ws_1", sessionId: "ses_1" },
    organizationId: "org_a",
    startedAt: 1_000,
  })
  expect(useRemoteThreadStore.getState().threads[start.key]?.organizationId).toBe("org_a")
  const stopB = useRemoteThreadStore.getState().watch(start, {
    owner: { workspaceId: "ws_2", sessionId: "ses_2" },
    organizationId: "org_b",
    startedAt: 2_000,
  })
  const entry = useRemoteThreadStore.getState().threads[start.key]
  expect(entry?.organizationId).toBe("org_b")
  expect(entry?.status).toBeNull()
  expect(Object.keys(entry?.owners ?? {})).toEqual(["ws_2:ses_2"])
  stopA()
  stopB()
})

test("status polling rotates unsettled tasks when more than ten exist", () => {
  const now = 50_000
  const threads: Record<string, RemoteThreadEntry> = {}
  for (let index = 0; index < 12; index += 1) {
    const id = `rsc_${String(index).padStart(2, "0")}`
    threads[`command:${id}`] = makeEntry({
      id,
      firstSeenAt: now - 10_000,
      checkedAt: index < 10 ? now - (10 - index) * 1000 : null,
      viewers: 1,
    })
  }
  const selected = selectRemoteThreadKeysToCheck(threads, "org_a", now)
  expect(selected).toHaveLength(10)
  expect(selected[0]).toBe("command:rsc_10")
  expect(selected[1]).toBe("command:rsc_11")
  expect(selected[2]).toBe("command:rsc_00")
})

test("a long chat discovers remote tasks from send and multi-call scripts without misattributing send output to create or owning status-only checks", () => {
  const now = 100_000
  const messages: UIMessage[] = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "Is it working on it?" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [{
        type: "dynamic-tool",
        toolCallId: "call_script_1",
        toolName: "execute",
        state: "output-available",
        input: { code: "return await tools['openwork-cloud'].execute_capability({ name: 'remote-session:send', body: { sessionId: 'ses_remote', prompt: 'Continue' } })" },
        output: JSON.stringify({
          target: "desktop",
          requestId: "rsr_1",
          sessionId: "ses_remote",
          workspaceId: "ws_remote",
          commandId: "rsc_long_chat",
          state: "accepted",
        }),
        callProviderMetadata: {
          openwork: {
            toolStartedAt: now - 5_000,
            codeMode: {
              calls: [
                {
                  tool: "openwork-cloud.execute_capability",
                  status: "completed",
                  input: { name: "remote-session:send", body: { sessionId: "ses_remote", workspaceId: "ws_remote", prompt: "Continue" } },
                },
                {
                  tool: "openwork-cloud.execute_capability",
                  status: "completed",
                  input: { name: "remote-session:create", body: { target: "desktop", title: "Other task", prompt: "Other" } },
                },
              ],
              details: [],
            },
          },
        },
      }],
    },
  ]

  const tasks = conversationRemoteTasks(messages)
  expect(tasks.current.map((task) => task.start.key)).toEqual(["command:rsc_long_chat"])
  expect(tasks.current[0]?.start.title).toBe("Task")
  expect(tasks.current[0]?.start.sessionId).toBe("ses_remote")

  const statusOnly: UIMessage[] = [
    { id: "u0", role: "user", parts: [{ type: "text", text: "How are my tasks?" }] },
    {
      id: "a0",
      role: "assistant",
      parts: [{
        type: "dynamic-tool",
        toolCallId: "call_status",
        toolName: "openwork-cloud_execute_capability",
        state: "output-available",
        input: { name: "remote-session:status", body: { threads: [{ commandId: "rsc_good" }, { commandId: "rsc_bogus" }] } },
        output: JSON.stringify({
          threads: [
            { ref: "rsc_good", changed: true, target: "desktop", title: "Build clip", sessionId: "ses_good", workspaceId: "ws_good", computerId: "cmp_1" },
            { ref: "rsc_bogus", changed: true, target: "desktop", state: "error", error: { code: "unknown_command", message: "Not available" } },
          ],
        }),
      }],
    },
    { id: "u1", role: "user", parts: [{ type: "text", text: "Thanks" }] },
  ]
  const statusActivities = remoteThreadActivitiesFromToolPart(statusOnly[1]!.parts[0] as never)
  expect(statusActivities.map((activity) => activity.start.key)).toEqual(["command:rsc_good"])
  expect(conversationRemoteTasks(statusOnly).earlier).toEqual([])
})

test("merging remote thread starts keeps a longer prompt over a truncated cached one", () => {
  const truncated = makeEntry({ id: "rsc_prompt" }).start
  const merged = mergeRemoteThreadStart(
    { ...truncated, prompt: "Short cached…" },
    { ...truncated, prompt: "Full prompt from the original message history" },
  )
  expect(merged.prompt).toBe("Full prompt from the original message history")
})

test("a fresh draft store reopens a remote follow-up for the same member only and mints a fresh message id when edited", () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  const scope = cloudSessionDraftScope({ principalId: "member_1", organizationId: "org_1" })
  const otherScope = cloudSessionDraftScope({ principalId: "member_2", organizationId: "org_1" })
  const route = remoteSessionRouteId("command:rsc_draft")
  const first = createSessionDraftStore({ storage })
  expect(first.save(scope, "remote", route, { text: "Also check the dates", mode: "prompt" }).status).toBe("saved")
  first.dispose()
  const reopened = createSessionDraftStore({ storage })
  expect(reopened.get(scope, "remote", route)?.text).toBe("Also check the dates")
  expect(reopened.get(otherScope, "remote", route)).toBeNull()
  reopened.clear(scope, "remote", route)
  expect(createSessionDraftStore({ storage }).get(scope, "remote", route)).toBeNull()

  const firstId = remoteFollowUpDraftMessageId(scope, "command:rsc_draft", "Also check the dates")
  expect(remoteFollowUpDraftMessageId(scope, "command:rsc_draft", "  Also check the dates  ")).toBe(firstId)
  const editedId = remoteFollowUpDraftMessageId(scope, "command:rsc_draft", "Also check the dates and totals")
  expect(editedId).not.toBe(firstId)
  clearRemoteFollowUpDraftMessageId(scope, "command:rsc_draft")

  useRemoteThreadStore.getState().applyBoundSessions("org_1", [{
    threadKey: "command:rsc_bound",
    commandId: "rsc_bound",
    parentSessionId: "ses_parent_1",
    parentWorkspaceId: "ws_parent_1",
    title: "Release notes",
    prompt: "Check the release notes",
    target: "desktop",
    status: {
      ref: "rsc_bound",
      changed: true,
      version: "v_bound",
      target: "desktop",
      state: "running",
      waitingFor: null,
      title: "Release notes",
      computerId: "cmp_1",
      computerLabel: "Studio computer",
      sessionId: "ses_remote_1",
      workspaceId: "ws_remote_1",
      messageCount: 2,
      preview: null,
      latestStep: "Reading changelog",
      error: null,
      observedAt: 1000,
      pending: null,
    },
    activeSince: 500,
    updatedAt: 1000,
    tailUpdatedAt: 1000,
  }], {
    replace: true,
    tails: {
      "command:rsc_bound": {
        title: "Release notes",
        nextCursor: null,
        messages: [{ id: "m1", role: "assistant", text: "Ready", toolCalls: [], error: null, createdAt: 1, completedAt: 2 }],
      },
    },
  })
  const bound = useRemoteThreadStore.getState().threads["command:rsc_bound"]
  expect(bound?.status?.computerLabel).toBe("Studio computer")
  expect(bound?.owners["ws_parent_1:ses_parent_1"]).toEqual({ workspaceId: "ws_parent_1", sessionId: "ses_parent_1" })
  expect(useRemoteThreadStore.getState().tailsByKey["command:rsc_bound"]?.messages[0]?.text).toBe("Ready")

  const settledEntry = makeEntry({
    id: "rsc_settled_bound",
    organizationId: "org_1",
    owners: { "ws_parent_1:ses_parent_1": { workspaceId: "ws_parent_1", sessionId: "ses_parent_1" } },
    status: {
      ref: "rsc_settled_bound",
      changed: true,
      version: "v_done",
      target: "desktop",
      state: "idle",
      waitingFor: null,
      title: "Completed remote task",
      computerId: "cmp_1",
      computerLabel: "Studio computer",
      sessionId: "ses_remote_done",
      workspaceId: "ws_remote_done",
      messageCount: 4,
      preview: "Done",
      latestStep: null,
      error: null,
      observedAt: 2000,
      pending: null,
    },
  })
  const emptyTasks = { current: [], earlier: [], followUps: [] }
  expect(
    selectComposerRemoteTasks(emptyTasks, { [settledEntry.start.key]: settledEntry }, "org_1", 5000, { workspaceId: "ws_parent_1", sessionId: "ses_parent_1" }, { includeSettled: true })
      .map((task) => task.start.key),
  ).toEqual(["command:rsc_settled_bound"])
  expect(
    selectComposerRemoteTasks(emptyTasks, { [settledEntry.start.key]: settledEntry }, "org_1", 5000, { workspaceId: "ws_parent_1", sessionId: "ses_parent_1" }, { includeSettled: false }),
  ).toEqual([])
  expect(remoteTailIsStale({ status: settledEntry.status, activeSince: 1_000, tailUpdatedAt: 2_000 }, { messageCount: 4 })).toBe(false)
  expect(remoteTailIsStale({ status: settledEntry.status, activeSince: 1_000, tailUpdatedAt: 2_000 }, { messageCount: 2 })).toBe(true)
  expect(remoteTailIsStale({ status: settledEntry.status, activeSince: 1_000, tailUpdatedAt: 1_500 }, { messageCount: 4 })).toBe(true)
  expect(remoteTailIsStale({ status: settledEntry.status, activeSince: 3_000, tailUpdatedAt: 2_000 }, { messageCount: 4 })).toBe(true)
  useRemoteThreadStore.getState().clearAll()
})

test("opening a conversation checks all its earlier remote starts, including an overnight task", () => {
  const starts: UIMessage["parts"] = Array.from({ length: 12 }, (_, i) => ({
    type: "dynamic-tool", toolName: "openwork-cloud_execute_capability", toolCallId: `start_${i}`,
    state: "output-available", input: { name: "remote-session:create", body: { target: "desktop", prompt: "Review" } },
    output: { commandId: `rsc_${i}`, target: "desktop" },
    callProviderMetadata: { openwork: { toolStartedAt: i === 0 ? Date.now() - 8 * 3_600_000 : Date.now() } },
  }))
  const tasks = conversationRemoteTasks([
    { id: "u", role: "user", parts: [] },
    { id: "a", role: "assistant", parts: starts },
    { id: "next", role: "user", parts: [] },
  ])
  expect(tasks.earlier.map(task => task.start.key).sort()).toEqual(starts.map((_, i) => `command:rsc_${i}`).sort())
})

test("live sync only falls back to a status read for watched tasks missing from its snapshot", () => {
  const now = 100_000
  const bound = { ...makeEntry({ id: "bound" }), streamCovered: true }
  const cloud = makeEntry({ id: "cloud" })
  cloud.start = { ...cloud.start, key: "cloud:cloud", target: "cloud", ref: { sessionId: "cloud" } }
  const closed = makeEntry({ id: "closed", viewers: 0, lastViewedAt: now })
  const threads = Object.fromEntries([bound, cloud, closed].map(entry => [entry.start.key, entry]))
  expect(selectRemoteThreadKeysToCheck(threads, "org_a", now, true)).toEqual(["cloud:cloud"])
})

test("a stale first batch still gives older remote tasks a turn", () => {
  const entries = Array.from({ length: 12 }, (_, index) => makeEntry({ id: String(index), firstSeenAt: 1000 + index }))
  const state = useRemoteThreadStore.getState()
  const stops = entries.map(entry => state.watch(entry.start, { organizationId: "org_stale_batch", startedAt: entry.firstSeenAt }))
  try {
    const pick = () => selectRemoteThreadKeysToCheck(useRemoteThreadStore.getState().threads, "org_stale_batch", 3000)
    const first = pick()
    expect(first).toHaveLength(10)
    state.apply({ threads: first.map(key => ({ ref: key.slice("command:".length), version: "v1", changed: false, stale: true })), retryAfterMs: 1000 }, first, 2500)
    const unqueried = entries.filter(entry => !first.includes(entry.start.key)).map(entry => entry.start.key)
    expect(pick().slice(0, 2).sort()).toEqual(unqueried.sort())
    expect(useRemoteThreadStore.getState().threads[first[0]!]!.checkedAt).toBeNull()
  } finally {
    for (const stop of stops) stop()
  }
})
