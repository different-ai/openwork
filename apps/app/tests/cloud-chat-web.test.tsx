import { setHostedWebRuntimeSource } from "../src/react-app/kernel/hosted-web-runtime"
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { MemberSessionListResponse } from "@openwork/types/den/remote-sessions"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, useLocation, useNavigate } from "react-router"

import * as den from "../src/app/lib/den"
import { TooltipProvider } from "../src/components/ui/tooltip"
import { DesktopConfigProvider } from "../src/react-app/domains/cloud/desktop-config-provider"
import { DenAuthContext, publishVerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"
import { LocalProvider } from "../src/react-app/kernel/local-provider"
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform"
import * as cloudRunControls from "../src/react-app/domains/session/chat/cloud-run-control"
import { clearPersistedRemoteThreads } from "../src/react-app/domains/session/remote-threads/remote-thread-store"
import { useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store"
import { t } from "../src/i18n"
import { cloudSessionDraftScope } from "../src/react-app/domains/session/sync/draft-store"
import { clearSignInReturnTarget, recordSignInReturnTarget } from "../src/app/lib/den-sign-in-return"
import { CloudChatWeb, cloudChatWebLocation } from "../src/react-app/shell/cloud-chat-web"
import { ShellConfigProvider } from "../src/react-app/shell/shell-config"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

afterEach(() => {
  publishVerifiedDenIdentity(null)
  clearPersistedRemoteThreads()
  mock.restore()
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const identity = { organizationId: "org_web_chat", principalId: "member_web_chat" }
const scope = cloudSessionDraftScope(identity)
const sessionId = "ses_examplechat0000000"
const title = "Plan the launch"
const chatPath = `/cloud-chats?chat=${sessionId}`
const linkKey = ["den", "cloud-chat-link", scope, sessionId]
const commandId = "cmd_registered_run"
const commandKey = `command:${commandId}`
const taskPath = `/cloud-chats?task=${commandId}`
const registeredComputer = { id: "registered_tower", label: "Studio tower" }
const taskTitle = "Summarize the meeting"
const taskText = "The meeting summary is ready."
const memberSessions: MemberSessionListResponse = {
  ceiling: "created", optIn: true, computers: [],
  sessions: [{
    key: commandKey, commandId, origin: "remote", reach: "reachable", state: "idle",
    computerId: registeredComputer.id, computerLabel: registeredComputer.label,
    workspaceId: "ws_studio", workspaceName: "Shared", sessionId: "ses_registered_task", title: taskTitle,
    waitingFor: null, pending: null, latestStep: null, updatedAt: null,
  }],
}
const taskTranscript = {
  target: "desktop", sessionId: "ses_registered_task", title: taskTitle, nextCursor: null,
  messages: [{ id: "msg_task_summary", role: "assistant", text: taskText, createdAt: 1, completedAt: 2 }],
}

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 50 && !condition(); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  expect(condition()).toBe(true)
}

function ChatEntry() {
  return useLocation().pathname === "/cloud-chats" ? <CloudChatWeb /> : null
}

function fixture() {
  const settings = { ...den.readDenSettings(), authToken: "test", activeOrgId: identity.organizationId }
  const client = den.createDenClient({ baseUrl: "http://localhost", token: "test" })
  spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected fetch from Cloud chat test") })
  spyOn(den, "readDenSettings").mockReturnValue(settings)
  spyOn(den, "createDenClient").mockReturnValue(client)
  spyOn(client, "getOrgFeatures").mockResolvedValue({ cloudChats: true, computers: false })
  spyOn(client, "getOpenWorkWebAccess").mockResolvedValue({ hasAccess: true, memberHasAccess: true, accessSource: "complimentary" })
  spyOn(client, "listCloudChats").mockResolvedValue({ chats: [{ sessionId, title }], nextCursor: null })
  const cloudComposer = spyOn(client, "getCloudChatComposer").mockResolvedValue({ agents: ["build", "plan"], modelId: "model" })
  const status = spyOn(client, "getRemoteSessionStatus").mockResolvedValue({ threads: [], retryAfterMs: null })
  const listSessions = spyOn(client, "listMemberSessions").mockResolvedValue({ ...memberSessions, sessions: [] })
  const action = spyOn(client, "remoteSessionAction").mockResolvedValue({ target: "cloud", sessionId, title, messages: [] })
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  publishVerifiedDenIdentity(identity)

  let back: () => void
  function TestLocation() {
    const location = useLocation()
    const navigate = useNavigate()
    back = () => void navigate(-1)
    return <output data-test-location="">{location.pathname}{location.search}</output>
  }

  return {
    host, client, action, status, listSessions, cloudComposer, query,
    location: () => host.querySelector("[data-test-location]")?.textContent,
    main: () => host.querySelector("main"),
    back: () => act(async () => back()),
    click: (label: string) => act(async () => {
      const element = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => (button.getAttribute("aria-label") ?? button.textContent)?.trim() === label)
      expect(element).toBeDefined()
      element?.click()
    }),
    mount: (path: string, account = identity, routerKey = "initial") => act(async () => {
      publishVerifiedDenIdentity(account)
      root.render(
        <QueryClientProvider client={query}>
          <DenAuthContext.Provider value={{ verifiedIdentity: account, user: null, status: "signed_in", isSignedIn: true, error: null, refresh: async () => {} }}>
            <PlatformProvider value={createDefaultPlatform()}>
              <MemoryRouter key={routerKey} initialEntries={[path]}>
                <DesktopConfigProvider><LocalProvider><ShellConfigProvider><TooltipProvider><ChatEntry /></TooltipProvider></ShellConfigProvider></LocalProvider></DesktopConfigProvider>
                <TestLocation />
              </MemoryRouter>
            </PlatformProvider>
          </DenAuthContext.Provider>
        </QueryClientProvider>,
      )
    }),
    async cleanup() {
      await act(async () => root.unmount())
      query.clear()
      host.remove()
    },
  }
}

test("an invalid chat link makes no read and can recover to the new-chat composer", async () => {
  const view = fixture()
  try {
    await view.mount("/cloud-chats?chat=invalid")
    await settle(() => Boolean(view.main()?.textContent?.includes("This chat isn’t available.")))
    expect(view.action).not.toHaveBeenCalled()
    await view.click("Start a new chat")
    expect(view.location()).toBe("/cloud-chats")
    expect(view.main()?.querySelector("h1")?.textContent).toBe("What do you need done?")
    expect(view.main()?.querySelector("[data-cloud-start-composer]")).not.toBeNull()
    await view.back()
    expect(view.location()).toBe("/cloud-chats?chat=invalid")
    expect(view.action).not.toHaveBeenCalled()
  } finally {
    await view.cleanup()
  }
})

test("task deep links verify the command, open a remote thread, and survive back and reload", async () => {
  const view = fixture()
  try {
    const directory = Promise.withResolvers<MemberSessionListResponse>()
    view.listSessions.mockReturnValueOnce(directory.promise).mockResolvedValue(memberSessions)
    view.action.mockResolvedValue(taskTranscript)
    const surface = () => view.main()?.querySelector(`[data-remote-session-surface="${commandKey}"]`)
    // An explicit task wins even if an old chat parameter is present.
    await view.mount(`${taskPath}&chat=${sessionId}`)
    await settle(() => view.listSessions.mock.calls.length === 1)
    expect(view.listSessions.mock.calls[0]?.[0]).toBe(identity.organizationId)
    expect(view.main()?.textContent).toContain("Opening task")
    expect(surface()).toBeNull()
    expect(view.action).not.toHaveBeenCalled()
    await act(async () => directory.resolve(memberSessions))
    await settle(() => Boolean(surface()?.textContent?.includes(taskText)))
    expect(view.main()?.querySelector(`[data-remote-session-header="${commandKey}"] h1`)?.textContent).toBe(taskTitle)
    expect(view.action.mock.calls[0]?.slice(0, 3)).toEqual([identity.organizationId, "read", expect.objectContaining({ sessionId: "ses_registered_task", workspaceId: "ws_studio" })])
    expect(view.action.mock.calls.every(([, , input]) => input.cloudChat !== true && input.sessionId !== sessionId)).toBe(true)
    expect(view.cloudComposer).not.toHaveBeenCalled()

    await view.click("New session")
    expect(view.location()).toBe("/cloud-chats")
    await view.back()
    expect(view.location()).toBe(`${taskPath}&chat=${sessionId}`)
    await settle(() => Boolean(surface()?.textContent?.includes(taskText)))

    await act(async () => clearPersistedRemoteThreads())
    await view.mount(taskPath, identity, "reloaded")
    await settle(() => Boolean(surface()?.textContent?.includes(taskText)))
    expect(view.listSessions.mock.calls.length).toBeGreaterThan(1)
    expect(view.action.mock.calls.every(([, , input]) => input.cloudChat !== true && input.sessionId !== sessionId)).toBe(true)
    expect(view.status.mock.calls.every(([, input]) => input.cloudChat !== true)).toBe(true)
  } finally {
    await view.cleanup()
  }
})

test("starting on a registered computer explains its limits and opens a task instead of a Cloud chat", async () => {
  const view = fixture()
  view.cloudComposer.mockRejectedValue(new Error("Cloud catalog offline"))
  const draftKey = JSON.stringify(["new-cloud-chat", scope])
  const createChat = spyOn(view.client, "createCloudChat")
  const start = spyOn(view.client, "startRegisteredSession").mockResolvedValue({
    commandId, computerId: registeredComputer.id, workspaceId: "ws_studio", target: "registered", state: "queued",
  })
  spyOn(view.client, "getOrgFeatures").mockResolvedValue({ cloudChats: true, computers: true })
  spyOn(cloudRunControls, "CloudRunComputerPicker").mockImplementation(({ onSelect }) => (
    <button type="button" onClick={() => onSelect({ ...registeredComputer, registered: true })}>Choose Studio tower</button>
  ))
  view.listSessions.mockResolvedValue(memberSessions)
  view.action.mockResolvedValue(taskTranscript)
  useComposerStateStore.getState().setDraft(draftKey, taskTitle)
  try {
    await view.mount("/cloud-chats")
    await settle(() => Boolean(view.main()?.querySelector("header")?.textContent?.includes("Choose Studio tower")))
    await settle(() => Boolean(view.main()?.querySelector('button[aria-label="Models unavailable"]')))
    await view.click("Choose Studio tower")
    expect(view.main()?.querySelector("[data-cloud-start-composer]")?.textContent).toContain(
      "Runs a new session on Studio tower with its default model. Text only.",
    )
    expect(view.main()?.querySelector('button[aria-label="Change model"]')).toBeNull()
    expect(view.main()?.querySelector('button[aria-label="Models unavailable"]')).toBeNull()
    const sendLabel = t("composer.run_task")
    await settle(() => Boolean(view.main()?.querySelector(`button[aria-label="${sendLabel}"]:not([disabled])`)))
    await view.click(sendLabel)
    await settle(() => view.location() === taskPath)
    await settle(() => Boolean(view.main()?.querySelector(`[data-remote-session-surface="${commandKey}"]`)?.textContent?.includes(taskText)))
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith(identity.organizationId, expect.objectContaining({ computerId: registeredComputer.id, prompt: taskTitle }))
    expect(createChat).not.toHaveBeenCalled()
    await view.back()
    expect(view.location()).toBe("/cloud-chats")
  } finally {
    await view.cleanup()
    useComposerStateStore.getState().clearSession(draftKey)
  }
})

test.each([true, false])("a new chat stays blocked and only a temporary outage allows a follow-up on the saved model (retryable: %s)", async retryable => {
  const view = fixture()
  const followUp = JSON.stringify(["cloud-thread", scope, `cloud:${sessionId}`])
  const fresh = JSON.stringify(["new-cloud-chat", scope])
  const draft = "Keep working on the plan"
  useComposerStateStore.getState().setDraft(followUp, draft)
  useComposerStateStore.getState().setDraft(fresh, draft)
  view.status.mockResolvedValue({ retryAfterMs: null, threads: [{
    ref: sessionId, changed: true, version: "v1", state: "idle", target: "cloud",
    sessionId, title, workspaceId: null, waitingFor: null, computerId: null, computerLabel: null,
    pending: null, observedAt: 1, messageCount: null, preview: null, error: null,
  }] })
  view.cloudComposer.mockRejectedValue(Object.assign(new den.DenApiError(503, "cloud_catalog_unavailable", "Catalog offline"), { retryable }))
  view.action.mockImplementation(async (_org, action, input) => action === "send"
    ? { state: "accepted", sessionId, messageId: input.messageId }
    : { target: "cloud", sessionId, title, messages: [] })
  const sendLabel = t("composer.run_task")
  const send = () => view.main()?.querySelector<HTMLButtonElement>(`button[aria-label="${sendLabel}"]`)
  const pickerOffline = () => Boolean(view.main()?.querySelector('button[aria-label="Models unavailable"]'))
  try {
    await view.mount("/cloud-chats")
    await settle(pickerOffline)
    expect(send()?.disabled).toBe(true)
    await view.click(title)
    await settle(() => pickerOffline() && send()?.disabled === !retryable)
    const sends = () => view.action.mock.calls.filter(([, action]) => action === "send")
    await view.click(sendLabel)
    if (!retryable) {
      expect(sends()).toHaveLength(0)
      return
    }
    await settle(() => sends().length === 1)
    expect(sends()[0]?.[2]).toMatchObject({ cloudChat: true, sessionId, prompt: draft })
    expect(sends()[0]?.[2]).not.toHaveProperty("model")
  } finally {
    await view.cleanup()
    useComposerStateStore.getState().clearSession(followUp)
    useComposerStateStore.getState().clearSession(fresh)
  }
})

test("an account switch hides the previous member’s task until the new membership is verified", async () => {
  const view = fixture()
  const directory = Promise.withResolvers<MemberSessionListResponse>()
  try {
    view.listSessions.mockResolvedValueOnce(memberSessions).mockReturnValue(directory.promise)
    view.action.mockResolvedValue(taskTranscript)
    await view.mount(taskPath)
    await settle(() => Boolean(view.main()?.textContent?.includes(taskText)))
    view.action.mockClear()

    await view.mount(taskPath, { ...identity, principalId: "another_member" })
    await settle(() => view.listSessions.mock.calls.length === 2)
    expect(view.main()?.querySelector("[data-remote-session-surface]")).toBeNull()
    expect(view.main()?.textContent).not.toContain(taskTitle)
    expect(view.main()?.textContent).not.toContain(taskText)
    await act(async () => directory.resolve({ ...memberSessions, sessions: [] }))
    await settle(() => Boolean(view.main()?.textContent?.includes("This task isn’t available.")))
    expect(view.action).not.toHaveBeenCalled()
    await view.click("Start a new chat")
    expect(view.location()).toBe("/cloud-chats")
  } finally {
    await view.cleanup()
  }
})

test("reselecting the current chat doesn’t add a browser history entry", async () => {
  const view = fixture()
  try {
    await view.mount("/cloud-chats")
    await settle(() => Boolean(view.host.querySelector('[aria-label="Chat history"]')?.textContent?.includes(title)))
    await view.click(title)
    await settle(() => Boolean(view.main()?.querySelector("[data-remote-session-surface]")))
    expect(view.location()).toBe(chatPath)
    await view.click(title)
    await view.back()
    expect(view.location()).toBe("/cloud-chats")
    expect(view.main()?.querySelector("[data-cloud-start-composer]")).not.toBeNull()
  } finally {
    await view.cleanup()
  }
})

test("a transient refresh keeps the open chat, but a denial discards its verified view", async () => {
  const view = fixture()
  try {
    view.action.mockRejectedValue(new den.DenApiError(503, "cloud_chat_unavailable", "Internal details"))
    await view.mount(chatPath)
    await settle(() => Boolean(view.main()?.textContent?.includes("Couldn’t open this chat.")))
    expect(view.main()?.textContent).not.toContain("Internal details")
    expect(view.main()?.querySelector("[data-remote-session-surface]")).toBeNull()

    view.action.mockResolvedValue({ target: "cloud", sessionId, title, messages: [] })
    await view.click("Retry")
    await settle(() => Boolean(view.main()?.querySelector("[data-remote-session-surface]")))
    const surface = view.main()?.querySelector("[data-remote-session-surface]")
    expect(view.main()?.querySelector("h1")?.textContent).toBe(title)

    view.action.mockRejectedValue(new den.DenApiError(503, "cloud_chat_unavailable", "Internal details"))
    await act(async () => view.query.invalidateQueries({ queryKey: linkKey, exact: true }))
    await settle(() => Boolean(view.main()?.textContent?.includes("Last verified at")))
    expect(view.main()?.querySelector("[data-remote-session-surface]")).toBe(surface)

    view.action.mockRejectedValue(new den.DenApiError(403, "forbidden", "Internal details"))
    await view.click("Retry")
    await settle(() => Boolean(view.main()?.textContent?.includes("This chat isn’t available.")))
    expect(view.main()?.querySelector("[data-remote-session-surface]")).toBeNull()
    expect(view.main()?.textContent).not.toContain(title)
    expect(view.query.getQueryData(linkKey)).toEqual({ kind: "unavailable" })
  } finally {
    await view.cleanup()
  }
})

test("reopening a verified Cloud chat shows its transcript while refreshing and discards it on denial", async () => {
  const view = fixture()
  const firstText = "The draft schedule is ready."
  const updatedText = "The final schedule is ready."
  const transcript = (text: string) => ({
    target: "cloud", sessionId, title, nextCursor: null,
    messages: [{ id: "msg_schedule", role: "assistant", text, createdAt: 1, completedAt: 2 }],
  })
  const cold = Promise.withResolvers<ReturnType<typeof transcript>>()
  const refresh = Promise.withResolvers<ReturnType<typeof transcript>>()
  const denied = Promise.withResolvers<ReturnType<typeof transcript>>()
  const surface = () => view.main()?.querySelector("[data-remote-session-surface]")
  const loading = () => view.main()?.querySelector('[data-thread-loading]')
  try {
    view.action.mockReturnValue(cold.promise)
    await view.mount("/cloud-chats")
    await settle(() => Boolean(view.host.querySelector('[aria-label="Chat history"]')?.textContent?.includes(title)))
    await view.click(title)
    expect(view.location()).toBe(chatPath)
    expect(view.action).toHaveBeenCalled()
    expect(view.main()?.textContent).toContain("Opening chat")
    expect(loading()).not.toBeNull()
    expect(loading()?.querySelector('[data-thread-loading-visual]')).toBeNull()
    expect(view.main()?.querySelector('[data-slot="skeleton"]')).toBeNull()
    await settle(() => Boolean(loading()?.querySelector('[data-thread-loading-visual]')))
    expect(loading()?.textContent).toContain("Loading latest messages")
    expect(surface()).toBeNull()
    expect(view.main()?.textContent).not.toContain(firstText)

    await act(async () => cold.resolve(transcript(firstText)))
    await settle(() => Boolean(surface()?.textContent?.includes(firstText)))
    await view.back()
    expect(view.main()?.querySelector("[data-cloud-start-composer]")).not.toBeNull()
    expect(view.main()?.textContent).not.toContain(firstText)

    view.action.mockClear()
    view.action.mockReturnValue(refresh.promise)
    await view.click(title)
    expect(view.location()).toBe(chatPath)
    expect(surface()?.textContent ?? "").toContain(firstText)
    expect(loading()).toBeNull()
    await settle(() => view.action.mock.calls.length > 0)
    expect(surface()?.textContent ?? "").toContain(firstText)
    expect(surface()?.textContent).not.toContain(updatedText)
    expect(loading()).toBeNull()

    await act(async () => refresh.resolve(transcript(updatedText)))
    await settle(() => Boolean(surface()?.textContent?.includes(updatedText)))
    expect(surface()?.textContent).not.toContain(firstText)

    await view.back()
    view.action.mockClear()
    view.action.mockReturnValue(denied.promise)
    await view.click(title)
    expect(surface()?.textContent ?? "").toContain(updatedText)
    await settle(() => view.action.mock.calls.length > 0)
    await act(async () => denied.reject(new den.DenApiError(403, "forbidden", "Internal details")))
    await settle(() => Boolean(view.main()?.textContent?.includes("This chat isn’t available.")))
    expect(surface()).toBeNull()
    expect(view.main()?.textContent).not.toContain(updatedText)
    expect(view.main()?.textContent).not.toContain("Internal details")

    const reopen = Promise.withResolvers<ReturnType<typeof transcript>>()
    view.action.mockReturnValue(reopen.promise)
    await view.back()
    await view.click(title)
    expect(view.main()?.textContent).toContain("Opening chat")
    expect(surface()).toBeNull()
    expect(view.main()?.textContent).not.toContain(updatedText)
  } finally {
    await view.cleanup()
  }
})

function hostedFixture() {
  const view = fixture()
  window.__OPENWORK_GATEWAY__ = { version: 1 }
  setHostedWebRuntimeSource({ read: () => "cloud", subscribe: () => () => undefined })
  spyOn(view.client, "getOrgFeatures").mockResolvedValue({ cloudChats: true, chatAndProjects: true })
  return view
}

afterEach(() => {
  setHostedWebRuntimeSource(null)
  Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__")
  clearSignInReturnTarget()
})

test.each([
  ["/cloud-chats", "/workspace/cloud%3Aorg_web_chat/session"],
  [chatPath, `/workspace/cloud%3Aorg_web_chat/session/${sessionId}`],
])("hosted Projects opens %s in the shared sidebar", async (path, target) => {
  const view = hostedFixture()
  try {
    await view.mount(path)
    await settle(() => view.location() === target)
    expect(view.action).not.toHaveBeenCalled()
  } finally {
    await view.cleanup()
  }
})

test("a sign-in return carries the chat and drops the grant from the shared route", async () => {
  const view = hostedFixture()
  try {
    recordSignInReturnTarget({ path: chatPath })
    const entry = cloudChatWebLocation({ pathname: "/signin", search: "?grant=test" })
    expect(entry).toEqual({ pathname: "/cloud-chats", search: `?chat=${sessionId}&grant=test` })
    await view.mount(`${entry?.pathname}${entry?.search}`)
    await settle(() => view.location() === `/workspace/cloud%3Aorg_web_chat/session/${sessionId}`)
  } finally {
    await view.cleanup()
  }
})

test("Projects respects assigned Web access before opening the shared route", async () => {
  const view = hostedFixture()
  try {
    const access = spyOn(view.client, "getOpenWorkWebAccess").mockResolvedValue({ hasAccess: true, memberHasAccess: false, accessSource: "complimentary" })
    await view.mount(chatPath)
    await settle(() => access.mock.calls.length > 0 && Boolean(view.host.querySelector("button")))
    expect(view.location()).toBe(chatPath)
    expect(view.action).not.toHaveBeenCalled()
  } finally {
    await view.cleanup()
  }
})

test("with Projects enabled, a task stays in its task view and New session opens the shared sidebar", async () => {
  const view = hostedFixture()
  try {
    view.listSessions.mockResolvedValue(memberSessions)
    view.action.mockResolvedValue(taskTranscript)
    await view.mount(taskPath)
    await settle(() => Boolean(view.main()?.textContent?.includes(taskText)))
    expect(view.location()).toBe(taskPath)
    await view.click("New session")
    await settle(() => view.location() === "/workspace/cloud%3Aorg_web_chat/session")
    await view.back()
    await settle(() => view.location() === taskPath)
  } finally {
    await view.cleanup()
  }
})

test("a hosted link waits for the Cloud decision before opening the shared route", async () => {
  const view = hostedFixture()
  let runtime: "pending" | "cloud" = "pending"
  const listeners = new Set<() => void>()
  setHostedWebRuntimeSource({
    read: () => runtime,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  try {
    await view.mount(chatPath)
    await settle(() => listeners.size > 0)
    expect(view.location()).toBe(chatPath)
    expect(view.action).not.toHaveBeenCalled()
    await act(async () => {
      runtime = "cloud"
      listeners.forEach(listener => listener())
    })
    await settle(() => view.location() === `/workspace/cloud%3Aorg_web_chat/session/${sessionId}`)
  } finally {
    await view.cleanup()
  }
})
