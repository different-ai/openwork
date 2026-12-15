import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, useLocation, useNavigate } from "react-router"

import * as den from "../src/app/lib/den"
import { TooltipProvider } from "../src/components/ui/tooltip"
import { DesktopConfigProvider } from "../src/react-app/domains/cloud/desktop-config-provider"
import { DenAuthContext, publishVerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"
import { LocalProvider } from "../src/react-app/kernel/local-provider"
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform"
import { useRemoteThreadStore } from "../src/react-app/domains/session/remote-threads/remote-thread-store"
import { cloudSessionDraftScope } from "../src/react-app/domains/session/sync/draft-store"
import { CloudChatWeb } from "../src/react-app/shell/cloud-chat-web"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

afterEach(() => {
  publishVerifiedDenIdentity(null)
  useRemoteThreadStore.getState().clearAll()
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

async function settle(condition: () => boolean) {
  for (let attempt = 0; attempt < 50 && !condition(); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  expect(condition()).toBe(true)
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
  spyOn(client, "getCloudChatComposer").mockResolvedValue({ agents: ["build", "plan"], modelId: "model" })
  spyOn(client, "getRemoteSessionStatus").mockResolvedValue({ threads: [], retryAfterMs: null })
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
    host, action, query,
    location: () => host.querySelector("[data-test-location]")?.textContent,
    main: () => host.querySelector("main"),
    back: () => act(async () => back()),
    click: (label: string) => act(async () => {
      const element = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => (button.getAttribute("aria-label") ?? button.textContent)?.trim() === label)
      expect(element).toBeDefined()
      element?.click()
    }),
    mount: (path: string) => act(async () => root.render(
      <QueryClientProvider client={query}>
        <DenAuthContext.Provider value={{ verifiedIdentity: identity, user: null, status: "signed_in", isSignedIn: true, error: null, refresh: async () => {} }}>
          <PlatformProvider value={createDefaultPlatform()}>
            <MemoryRouter initialEntries={[path]}>
              <DesktopConfigProvider><LocalProvider><TooltipProvider><CloudChatWeb /></TooltipProvider></LocalProvider></DesktopConfigProvider>
              <TestLocation />
            </MemoryRouter>
          </PlatformProvider>
        </DenAuthContext.Provider>
      </QueryClientProvider>,
    )),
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
  const skeleton = () => view.main()?.querySelector('[data-slot="skeleton"]')
  try {
    view.action.mockReturnValue(cold.promise)
    await view.mount("/cloud-chats")
    await settle(() => Boolean(view.host.querySelector('[aria-label="Chat history"]')?.textContent?.includes(title)))
    await view.click(title)
    expect(view.location()).toBe(chatPath)
    expect(view.action).toHaveBeenCalled()
    expect(view.main()?.textContent).toContain("Opening chat")
    expect(skeleton()).not.toBeNull()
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
    expect(skeleton()).toBeNull()
    await settle(() => view.action.mock.calls.length > 0)
    expect(surface()?.textContent ?? "").toContain(firstText)
    expect(surface()?.textContent).not.toContain(updatedText)
    expect(skeleton()).toBeNull()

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
