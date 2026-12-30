import { afterAll, afterEach, expect, jest, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { defaultScheduler, notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import type { CloudChatTurn } from "@openwork/types/den/remote-sessions"
import { createRoot } from "react-dom/client"
import * as den from "../src/app/lib/den"
import { DenAuthContext, publishVerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"
import { readRemoteThread, sendRemoteFollowUp } from "../src/react-app/domains/session/remote-threads/remote-thread-actions"
import { RemoteFollowUpComposer } from "../src/react-app/domains/session/remote-threads/remote-follow-up-composer"
import { useCloudChatComputerSelection } from "../src/react-app/domains/session/remote-threads/cloud-chat-computer-picker"
import { CloudCopyDestination, CloudFileChip, cloudCopyTarget } from "../src/react-app/domains/session/remote-threads/cloud-file-chip"
import { useSelectedComputerFiles } from "../src/react-app/domains/session/remote-threads/cloud-file-service"
import { CloudRunHistoryList, cloudRunHistoryKey } from "../src/react-app/domains/session/remote-threads/cloud-run-history"
import { useRemoteThreadStore, type RemoteThreadEntry } from "../src/react-app/domains/session/remote-threads/remote-thread-store"
import { useRemoteThreadConversation } from "../src/react-app/domains/session/remote-threads/use-remote-thread-conversation"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

afterEach(() => {
  publishVerifiedDenIdentity(null)
  useRemoteThreadStore.getState().clearAll()
  jest.useRealTimers()
  mock.restore()
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const identity = { organizationId: "org_cloud_conversation", principalId: "member_cloud_conversation" }
const sessionId = "ses_cloudconversation"
const key = `cloud:${sessionId}`
const start: RemoteThreadEntry["start"] = {
  key, ref: { sessionId }, toolCallId: "", title: "Planning", prompt: null, target: "cloud", sessionId,
  workspaceId: null, computerId: null, cloudChat: true,
}
const initialStatus: NonNullable<RemoteThreadEntry["status"]> = {
  ref: sessionId, changed: true, version: "v1", state: "idle", target: "cloud",
  sessionId, workspaceId: null, waitingFor: null, title: "Planning", computerId: null, computerLabel: null,
  pending: null, observedAt: 1, messageCount: null, preview: null, error: null,
}
const entry: RemoteThreadEntry = {
  organizationId: identity.organizationId, start, status: initialStatus, version: initialStatus.version,
  owners: {}, viewers: 1, lastViewedAt: 1, firstSeenAt: 1, checkedAt: 1, activeSince: null, stale: false,
  followedUpAt: null, followUpVersion: null, revivedAt: null,
}

function transport(features: Record<string, boolean> = {}) {
  const settings = { ...den.readDenSettings(), authToken: "test", activeOrgId: identity.organizationId }
  const client = den.createDenClient({ baseUrl: "http://localhost", token: "test" })
  spyOn(den, "readDenSettings").mockReturnValue(settings)
  spyOn(den, "createDenClient").mockReturnValue(client)
  spyOn(client, "getOrgFeatures").mockResolvedValue(features)
  return client
}

function userMessage(id: string) {
  return { id, role: "user", text: "Again", createdAt: 1, completedAt: null, parts: [] }
}

function ids(host: HTMLElement) {
  return [...host.querySelectorAll<HTMLElement>("[data-message-id]")].map((message) => message.dataset.messageId)
}

test("Cloud conversation wakes on reconnect, probes idle status without rereading, and reconciles identical prompts by native ID", async () => {
  jest.useFakeTimers()
  const advance = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms) }) }
  const client = transport({ cloudChats: true, computers: false })
  const binding = spyOn(client, "getCloudChatBinding").mockRejectedValue(new Error("Computers are off"))
  let status = initialStatus
  let messages = [userMessage("msg_original")]
  const action = spyOn(client, "remoteSessionAction").mockImplementation(async (_org, name, body) => {
    if (name === "read") return { target: "cloud", sessionId, title: null, messages }
    if (name === "send") return { sessionId, state: "accepted", messageId: body.messageId }
    throw new Error("Unexpected action")
  })
  const checks = spyOn(client, "getRemoteSessionStatus").mockImplementation(async () => ({ threads: [status], retryAfterMs: null }))
  const reads = () => action.mock.calls.filter(([, name]) => name === "read")
  const sends = () => action.mock.calls.filter(([, name]) => name === "send")
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  useRemoteThreadStore.setState({ threads: { [key]: entry } })
  publishVerifiedDenIdentity(identity)

  function Conversation() {
    const current = useRemoteThreadStore((state) => state.threads[key]) ?? entry
    const selection = useCloudChatComputerSelection(sessionId, current.organizationId)
    const conversation = useRemoteThreadConversation(current, selection)
    return <>
      {conversation.messages.map((message) => <div key={message.id} data-message-id={message.id} />)}
      <RemoteFollowUpComposer
        draft={conversation.draft}
        onDraftChange={conversation.setDraft}
        onSend={() => void conversation.sendFollowUp()}
        onStop={() => void conversation.stop()}
        running={false}
        disabled={false}
        sending={conversation.sending}
        stopping={conversation.stopping}
        error={conversation.actionError}
      />
      <button data-fill-draft="" onClick={() => conversation.setDraft("Again")}>Fill draft</button>
    </>
  }

  try {
    await act(async () => root.render(<QueryClientProvider client={query}>
      <DenAuthContext.Provider value={{ verifiedIdentity: identity, user: null, status: "signed_in", isSignedIn: true, error: null, refresh: async () => {} }}>
        <Conversation />
      </DenAuthContext.Provider>
    </QueryClientProvider>))
    await advance(1)
    expect(ids(host)).toEqual(["msg_original"])
    expect(host.querySelector("[data-remote-follow-up-computer]")).toBeNull()
    expect(reads()).toHaveLength(1)
    await advance(30_000)
    expect(checks).toHaveBeenCalled()
    expect(reads()).toHaveLength(1)

    status = { ...status, version: "v2" }
    messages = [...messages, userMessage("msg_other_client")]
    await act(async () => {
      window.dispatchEvent(new Event("online"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await advance(1)
    await advance(3_000)
    expect(ids(host)).toEqual(["msg_original", "msg_other_client"])
    expect(reads()).toHaveLength(2)
    expect(sends()).toHaveLength(0)

    await act(async () => host.querySelector<HTMLButtonElement>("[data-fill-draft]")?.click())
    const submit = () => act(async () => host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })))
    publishVerifiedDenIdentity({ ...identity, principalId: "other-member" })
    await submit()
    expect(sends()).toHaveLength(0)
    publishVerifiedDenIdentity(identity)
    await submit()
    expect(sends()).toHaveLength(1)
    const body = sends()[0]?.[2]
    const id = body?.messageId
    if (typeof id !== "string") throw new Error("Missing native message ID")
    expect(body).toEqual({ sessionId, cloudChat: true, prompt: "Again", messageId: id, expectedBindingRevision: null })
    expect(binding).not.toHaveBeenCalled()
    expect(ids(host)).toEqual(["msg_original", "msg_other_client", id])

    messages = [...messages, userMessage(id)]
    status = { ...status, version: "v3" }
    await act(async () => window.dispatchEvent(new Event("online")))
    await advance(3_000)
    expect(ids(host)).toEqual(["msg_original", "msg_other_client", id])
  } finally {
    await act(async () => root.unmount())
    query.clear()
    host.remove()
  }
})

test("Workbot computer access controls folder search, editing and attachment copy together", async () => {
  const client = transport({ cloudChats: true, computers: true })
  const computer = { id: "sandbox_" + "b".repeat(64), label: "Web", kind: "cloud_sandbox" as const, online: true, startsWhenNeeded: true, folder: "/shared" }
  spyOn(client, "getCloudChatBinding").mockResolvedValue({ computerId: computer.id, folder: computer.folder, label: computer.label, revision: "selected" })
  const directory = spyOn(client, "listCloudChatComputers").mockResolvedValue({ computers: [computer] })
  const workspace = spyOn(client, "cloudWorkspaceFile").mockRejectedValue(new Error("Unexpected computer wake"))
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  publishVerifiedDenIdentity(identity)
  const file = { type: "file" as const, filename: "plan.png", mediaType: "image/png", url: `openwork-cloud-file:${sessionId}/msg_plan/0` }
  function Attachment() {
    const selection = useCloudChatComputerSelection(sessionId, identity.organizationId)
    const files = useSelectedComputerFiles(selection)
    return <CloudCopyDestination.Provider value={cloudCopyTarget(selection)}>
      <span data-edit={!!files?.editable} data-search={!!files?.listWorkspaceFiles} />
      <CloudFileChip part={file} />
    </CloudCopyDestination.Provider>
  }
  const check = (allowed: boolean) => {
    const copy = () => host.querySelector('button[aria-label^="Copy to computer"]')
    expect(directory).toHaveBeenCalled()
    expect(!!copy()).toBe(allowed)
    expect(host.querySelector(`[data-edit="${allowed}"][data-search="${allowed}"]`)).not.toBeNull()
    expect(host.querySelector('[aria-label="Download plan.png"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Preview plan.png"]')).not.toBeNull()
  }
  const refresh = () => act(async () => { await query.refetchQueries({ queryKey: ["den", "cloud-chat-computers"] }) })
  try {
    notifyManager.setScheduler(queueMicrotask)
    await act(async () => root.render(<QueryClientProvider client={query}>
      <DenAuthContext.Provider value={{ verifiedIdentity: identity, user: null, status: "signed_in", isSignedIn: true, error: null, refresh: async () => {} }}>
        <Attachment />
      </DenAuthContext.Provider>
    </QueryClientProvider>))
    check(false)
    directory.mockResolvedValue({ computers: [{ ...computer, workspaceFiles: true }] })
    await refresh()
    check(true)
    directory.mockResolvedValue({ computers: [computer] })
    await refresh()
    check(false)
    directory.mockResolvedValue({ computers: [{ ...computer, workspaceFiles: true }] })
    await refresh()
    check(true)
    directory.mockRejectedValue(new Error("Directory unavailable"))
    await refresh()
    check(false)
    expect(workspace).not.toHaveBeenCalled()
  } finally {
    notifyManager.setScheduler(defaultScheduler)
    await act(async () => root.unmount())
    host.remove()
    query.clear()
  }
})

test("Cloud actions do not poll desktop requests or send across organizations", async () => {
  const client = transport()
  const action = spyOn(client, "remoteSessionAction").mockResolvedValue({ state: "pending", requestId: "req_wrong" })
  expect(await readRemoteThread(entry, { limit: 30 })).toMatchObject({ kind: "error", code: "cloud_chat_unavailable" })
  expect(action.mock.calls).toEqual([[identity.organizationId, "read", { sessionId, cloudChat: true, limit: 30 }, undefined]])
  expect(await sendRemoteFollowUp({ ...entry, organizationId: "org_elsewhere" }, "Again", "msg_other", null)).toMatchObject({ code: "unauthorized" })
  expect(await readRemoteThread({ ...entry, start: { ...start, target: "desktop" } }, { limit: 30 })).toMatchObject({ kind: "error", code: "not_started" })
  expect(action).toHaveBeenCalledTimes(1)

  action.mockResolvedValue({ state: "accepted", sessionId, messageId: "msg_other" })
  expect(await sendRemoteFollowUp(entry, "Again", "msg_expected")).toMatchObject({ code: "binding_unverified" })
  expect(await sendRemoteFollowUp(entry, "Again", "msg_expected", null)).toMatchObject({ code: "unconfirmed_send" })
  expect(action).toHaveBeenCalledTimes(2)
})

test("Native Cloud follow-up rejects unconfirmed sends, retries by turn content, and leaves draft cleanup to the composer", async () => {
  const client = transport()
  let accept = false
  const action = spyOn(client, "remoteSessionAction").mockImplementation(async (_org, name, body) => {
    if (name === "read") return { messages: [] }
    if (name === "send") return accept ? { sessionId, state: "accepted", messageId: body.messageId } : {}
    throw new Error("Unexpected action")
  })
  const sends = () => action.mock.calls.filter(([, name]) => name === "send").map(([, , body]) => body)
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const captured: { conversation?: ReturnType<typeof useRemoteThreadConversation> } = {}
  const data = "c2VjcmV0LWZpbGU="
  const files = [{ name: "notes.txt", mime: "text/plain", data }]
  const turn: CloudChatTurn = { prompt: "Read that file", files, agent: "plan", model: { providerId: "openwork", modelId: "model-one" } }
  const getConversation = () => {
    if (!captured.conversation) throw new Error("Missing conversation")
    return captured.conversation
  }
  publishVerifiedDenIdentity(identity)

  function Conversation({ revision }: { revision: string | null }) {
    captured.conversation = useRemoteThreadConversation(entry, { expectedBindingRevision: revision })
    return null
  }
  const render = (revision: string | null) => act(async () => root.render(
    <QueryClientProvider client={query}>
      <DenAuthContext.Provider value={{ verifiedIdentity: identity, user: null, status: "signed_in", isSignedIn: true, error: null, refresh: async () => {} }}>
        <Conversation revision={revision} />
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ))

  try {
    await render(null)
    const submit = getConversation().sendCloudTurn
    await act(async () => getConversation().setDraft("New draft text"))
    await act(async () => { await expect(submit(turn)).rejects.toThrow("Couldn’t confirm your message") })
    const retryCache = window.localStorage.getItem("openwork.remoteFollowUpId.v1")
    expect(retryCache).toContain("cloud-turn:")
    expect(retryCache).not.toContain(data)
    expect(retryCache).not.toContain(turn.prompt)
    expect(getConversation().draft).toBe("New draft text")
    expect(getConversation().messages).toEqual([])

    await render("latest-revision")
    accept = true
    await act(async () => { await getConversation().sendCloudTurn(turn) })
    const id = sends()[0]?.messageId
    expect(sends()[1]).toEqual({ ...turn, sessionId, cloudChat: true, expectedBindingRevision: "latest-revision", messageId: id })
    expect(getConversation().draft).toBe("New draft text")
    expect(getConversation().messages).toMatchObject([{ id, role: "user", parts: [
      { type: "text", text: turn.prompt },
      { type: "file", filename: "notes.txt", mediaType: "text/plain", url: `openwork-cloud-file:${sessionId}/${id}/0` },
    ] }])

    accept = false
    const variants: CloudChatTurn[] = [
      turn, { ...turn, agent: "build" }, { ...turn, agent: "build", model: { providerId: "openwork", modelId: "model-two" } },
      { ...turn, agent: "build", model: { providerId: "openwork", modelId: "model-two" }, files: [{ name: "notes.txt", mime: "text/plain", data: "b3RoZXI=" }] },
    ]
    for (const variant of variants) {
      await act(async () => { await expect(submit(variant)).rejects.toThrow("Couldn’t confirm your message") })
    }
    const newIds = new Set(sends().slice(2).map((body) => body.messageId))
    expect(newIds.size).toBe(variants.length)
    expect(newIds.has(id)).toBe(false)

    const otherMember = { ...identity, principalId: "other-member" }
    publishVerifiedDenIdentity(otherMember)
    await expect(submit(turn)).rejects.toThrow("account changed")
    publishVerifiedDenIdentity(identity)
    await act(async () => {
      const inFlight = submit(turn)
      publishVerifiedDenIdentity(otherMember)
      publishVerifiedDenIdentity(identity)
      await expect(inFlight).rejects.toThrow("account changed")
    })
    expect(sends()).toHaveLength(2 + variants.length)
  } finally {
    await act(async () => root.unmount())
    query.clear()
    host.remove()
  }
})

test("Run history shows immutable turn labels and catalog names without exposing IDs", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const query = new QueryClient()
  const runs = [
    { id: "run_old", conversationId: "conv_history", sessionId, messageId: "msg_old", requestedBy: identity.principalId, computerId: "old", computerLabel: "Laptop at submission", bindingRevision: "old-rev", folder: "/shared", modelId: "gwm_known", status: "completed" as const, createdAt: new Date(2).toISOString() },
    { id: "run_first", conversationId: "conv_history", sessionId, messageId: "msg_first", requestedBy: identity.principalId, computerId: null, computerLabel: null, bindingRevision: null, folder: null, modelId: "gwm_retired", status: "unknown" as const, createdAt: new Date(1).toISOString() },
  ]
  try {
    await act(async () => root.render(<CloudRunHistoryList runs={runs} models={[{ id: "gwm_known", name: "Model One", protocol: "openai" }]} />))
    const [known, unknown] = host.querySelectorAll("li")
    expect(known?.textContent).toContain("Model One")
    expect(known?.textContent).toContain("Laptop at submission")
    expect(known?.querySelector("time")?.getAttribute("datetime")).toBe(runs[0]?.createdAt)
    expect(unknown?.textContent).toContain("No computer")
    expect(unknown?.textContent).toContain("Outcome unconfirmed")
    expect(unknown?.textContent).not.toContain("Model One")
    expect(host.textContent).not.toContain("gwm_")
    expect(host.textContent).not.toContain("/shared")
    query.setQueryData(cloudRunHistoryKey(identity.organizationId, identity.principalId, sessionId), runs)
    expect(query.getQueryData(cloudRunHistoryKey(identity.organizationId, "other-member", sessionId))).toBeUndefined()
  } finally {
    await act(async () => root.unmount())
    query.clear()
    host.remove()
  }
})

test("Cloud follow-up sends the shown revision and never retries a stale target automatically", async () => {
  const client = transport()
  const action = spyOn(client, "remoteSessionAction").mockRejectedValue(new den.DenApiError(409, "binding_changed", "Choose a computer and try again."))

  expect(await sendRemoteFollowUp(entry, "Again", "msg_stable", "displayed-revision")).toMatchObject({ code: "binding_changed" })
  expect(action.mock.calls).toEqual([[identity.organizationId, "send", {
    sessionId, cloudChat: true, prompt: "Again", messageId: "msg_stable", expectedBindingRevision: "displayed-revision",
  }, undefined]])
})
