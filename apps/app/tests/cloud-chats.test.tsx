import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import * as den from "../src/app/lib/den"
import type { DenClient } from "../src/app/lib/den"
import type { CloudChat } from "@openwork/types/den/remote-sessions"
import { clearRemoteHelperOrigins, remoteHelperOrigin } from "../src/react-app/domains/session/remote-threads/remote-helper-navigation"
import { cloudSessionDraftScope } from "../src/react-app/domains/session/sync/draft-store"
import { getVerifiedDenIdentity, publishVerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"

const owned = !GlobalRegistrator.isRegistered && typeof document === "undefined"
beforeAll(() => {
  if (owned) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
})
afterAll(async () => { if (owned) await GlobalRegistrator.unregister() })

async function sidebar(
  client: Pick<DenClient, "listCloudChats" | "createCloudChat"> & Partial<Pick<DenClient, "remoteSessionAction">>,
  standalone = false,
  initialActiveId: string | null = null,
  address = { org: "org", scope: "member-a" },
) {
  const { CloudChatSection } = await import("../src/react-app/domains/session/sidebar/cloud-chats")
  const { SidebarProvider } = await import("../src/components/ui/sidebar")
  const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
  const platform = createDefaultPlatform()
  const cache = new QueryClient()
  const el = document.createElement("div")
  document.body.append(el)
  const root = (await import("react-dom/client")).createRoot(el)
  const opened: string[] = []
  const render = async (activeId: string | null) => act(async () => root.render(<QueryClientProvider client={cache}><PlatformProvider value={platform}><SidebarProvider>
    <CloudChatSection client={client} {...address} activeId={activeId} standalone={standalone} onOpen={key => opened.push(key)} />
  </SidebarProvider></PlatformProvider></QueryClientProvider>))
  await render(initialActiveId)
  const button = (label: string) => Array.from(el.querySelectorAll("button")).find(b => b.textContent?.trim() === label || b.ariaLabel === label || b.getAttribute("aria-label") === label)
  const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  async function click(label: string) {
    const target = button(label)
    if (!target) throw new Error(`Missing ${label}: ${el.textContent}`)
    await act(async () => target.click())
    await settle()
  }
  async function type(label: string, value: string) {
    const input = el.querySelector(`input[aria-label="${label}"]`)
    if (!input) throw new Error(`Missing ${label}: ${el.textContent}`)
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  async function nameChat(title: string) {
    await click("New Cloud chat")
    await type("Cloud chat name", title)
  }
  return { el, opened, click, button, nameChat, render, settle, type, async [Symbol.asyncDispose]() {
    await act(async () => root.unmount()); cache.clear(); clearRemoteHelperOrigins(); el.remove()
  } }
}

test("collapsed Desktop Cloud chats skip listing; pagination keeps one row per native ID and opens with no parent", async () => {
  const cursors: Array<string | undefined> = []
  await using ui = await sidebar({
    async listCloudChats(org, cursor) {
      expect(org).toBe("org")
      cursors.push(cursor)
      const chats = [{ sessionId: "ses_1", title: "Travel" }]
      if (cursor) chats.push({ sessionId: "ses_2", title: "Older" })
      return { chats, nextCursor: "page2" }
    },
    async createCloudChat() { throw new Error("Unexpected create") },
  })
  expect(cursors).toEqual([])
  await ui.click("Cloud chats")
  await ui.render("remote:cloud:ses_1")
  expect(ui.button("Travel")?.getAttribute("aria-current")).toBe("page")
  await ui.click("Show older chats")
  expect(ui.button("Show older chats")).toBeUndefined()
  expect(cursors).toEqual([undefined, "page2"])
  expect(ui.el.textContent?.match(/Travel/g)).toHaveLength(1)
  await ui.click("Older")
  expect(ui.opened).toEqual(["cloud:ses_2"])
  expect(remoteHelperOrigin(ui.opened[0]!, "member-a")?.start).toMatchObject({ target: "cloud", cloudChat: true, sessionId: "ses_2", prompt: null })
  expect(remoteHelperOrigin(ui.opened[0]!, "member-b")).toBeNull()
})

test("the standalone directory lists immediately and opens the same native chat", async () => {
  const cursors: Array<string | undefined> = []
  await using ui = await sidebar({
    async listCloudChats(_org, cursor) {
      cursors.push(cursor)
      return { chats: [{ sessionId: "ses_1", title: "Travel" }], nextCursor: null }
    },
    async createCloudChat() { throw new Error("Unexpected create") },
  }, true)
  await ui.settle()
  expect(ui.button("Cloud chats")?.getAttribute("aria-expanded")).toBe("true")
  expect(cursors).toEqual([undefined])
  await ui.click("Travel")
  expect(ui.opened).toEqual(["cloud:ses_1"])
})

test("a Web seat denial does not show stale chats even after a different create error", async () => {
  const { DenApiError } = await import("../src/app/lib/den")
  let allowed = true
  await using ui = await sidebar({
    async listCloudChats() {
      if (!allowed) throw new DenApiError(403, "openwork_web_access_required", "Unavailable")
      return { chats: [{ sessionId: "ses_1", title: "Private notes" }], nextCursor: null }
    }, async createCloudChat() { throw new Error("Lost acknowledgement") },
  })
  await ui.click("Cloud chats")
  expect(ui.button("Private notes")).toBeDefined()
  await ui.nameChat("Release plan")
  await ui.click("Create")
  expect(ui.button("Retry")).toBeDefined()
  allowed = false
  await ui.click("Refresh Cloud chats")
  expect(ui.el.textContent).toContain("Ask an admin")
  expect(ui.button("Private notes")).toBeUndefined()
  expect(ui.button("New Cloud chat")).toBeUndefined()
  expect(ui.el.querySelector('input[aria-label="Search chats"]')).toBeNull()
})

test("manual retry after an uncertain creation keeps the same intent and opens only the returned session", async () => {
  const attempts: CloudChat[] = []
  await using ui = await sidebar({
    async listCloudChats() { return { chats: [], nextCursor: null } },
    async createCloudChat(_org, chat) {
      attempts.push(chat)
      if (attempts.length === 1) throw new Error("Lost acknowledgement")
      return chat
    },
  })
  await ui.click("Cloud chats")
  await ui.nameChat("Release plan")
  const form = ui.el.querySelector("form")!
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
  await ui.settle()
  expect(attempts).toHaveLength(1)
  expect(ui.opened).toEqual([])
  await ui.click("Retry")
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toEqual(attempts[1])
  expect(attempts[0]!.sessionId).toMatch(/^ses_[a-f0-9]{32}$/)
  expect(ui.opened).toEqual([`cloud:${attempts[0]!.sessionId}`])
})

test("a confirmed creation shows up before the directory refresh finishes", async () => {
  const refresh = Promise.withResolvers<Awaited<ReturnType<DenClient["listCloudChats"]>>>()
  let lists = 0
  let created: CloudChat | undefined
  const existing = { sessionId: "ses_1", title: "Travel" }
  await using ui = await sidebar({
    async listCloudChats() {
      if (++lists === 1) return { chats: [existing], nextCursor: null }
      return refresh.promise
    },
    async createCloudChat(_org, chat) {
      created = chat
      return chat
    },
  }, true)
  await ui.settle()
  await ui.nameChat("Release plan")
  await ui.click("Create")
  expect(lists).toBe(2)
  expect(ui.button("Travel")).toBeDefined()
  expect(ui.button("Release plan")).toBeDefined()
  expect(created).toBeDefined()
  refresh.resolve({ chats: created ? [created, existing] : [existing], nextCursor: null })
  await ui.settle()
  expect(ui.el.textContent?.match(/Release plan/g)).toHaveLength(1)
})

test("search keeps older pages reachable, and clearing restores the current chat marker", async () => {
  const cursors: Array<string | undefined> = []
  await using ui = await sidebar({
    async listCloudChats(_org, cursor) {
      cursors.push(cursor)
      return cursor
        ? { chats: [{ sessionId: "ses_2", title: "Travel plans" }], nextCursor: null }
        : { chats: [{ sessionId: "ses_1", title: "Release notes" }], nextCursor: "older" }
    },
    async createCloudChat() { throw new Error("Unexpected create") },
  }, false, "remote:cloud:ses_1")
  await ui.settle()
  expect(ui.button("Cloud chats")?.getAttribute("aria-expanded")).toBe("true")
  expect(ui.button("Release notes")?.getAttribute("aria-current")).toBe("page")
  await ui.type("Search chats", "  PLANS   Travel ")
  expect(ui.button("Release notes")).toBeUndefined()
  expect(ui.el.textContent).toContain("No matches in loaded chats.")
  expect(cursors).toEqual([undefined])
  await ui.click("Search older chats")
  expect(cursors).toEqual([undefined, "older"])
  expect(ui.button("Travel plans")).toBeDefined()
  await ui.type("Search chats", "not here")
  expect(ui.el.textContent).toContain("No matching chats.")
  await ui.click("Clear search")
  expect(ui.button("Release notes")?.getAttribute("aria-current")).toBe("page")
  expect(ui.button("Travel plans")).toBeDefined()
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Search chats")
})

test("Cloud rows share Desktop pins and unread state without crossing accounts", async () => {
  const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store")
  const { cloudRowKey } = await import("../src/react-app/domains/session/sidebar/cloud-chat-row")
  const { getState } = useSessionManagementStore
  const chats = [{ sessionId: "ses_first", title: "First" }, { sessionId: "ses_second", title: "Second" }]
  const client = { listCloudChats: async () => ({ chats, nextCursor: null }), async createCloudChat() { throw new Error("Unexpected create") } }
  await using first = await sidebar(client, true)
  await using second = await sidebar(client, true, null, { org: "org", scope: "member-b" })
  const key = cloudRowKey("member-a", "ses_second")
  const titles = (host: HTMLElement) => [...host.querySelectorAll('[data-session-row-layout]')].map(node => node.getAttribute("title"))
  await first.settle()
  await second.settle()
  try {
    await act(async () => { getState().togglePin(key); getState().markUnread(key) })
    expect(titles(first.el)).toEqual(["Second", "First"])
    expect(titles(second.el)).toEqual(["First", "Second"])
    expect(first.button("Second")?.querySelector("[data-session-attention-indicator]")).not.toBeNull()
    expect(second.button("Second")?.querySelector("[data-session-attention-indicator]")).toBeNull()
    await first.click("Second")
    expect(getState().unreadIds).not.toContain(key)
    expect(getState().pinnedIds).toContain(key)
  } finally {
    await act(async () => { if (getState().pinnedIds.includes(key)) getState().togglePin(key); getState().clearUnread(key) })
  }
})

test("the initial list shows the Desktop activity indicator before the empty state invites creation", async () => {
  const page = Promise.withResolvers<Awaited<ReturnType<DenClient["listCloudChats"]>>>()
  await using ui = await sidebar({
    listCloudChats: () => page.promise,
    async createCloudChat() { throw new Error("Unexpected create") },
  }, true)
  expect(ui.el.querySelector('[data-sidebar="menu"][aria-label="Loading chats"]')?.getAttribute("aria-busy")).toBe("true")
  expect(ui.el.querySelectorAll('[data-session-loading-indicator]')).toHaveLength(1)
  expect(ui.el.querySelector('[data-sidebar="menu-skeleton"]')).toBeNull()
  expect(ui.el.textContent).not.toContain("No Cloud chats yet.")
  page.resolve({ chats: [], nextCursor: null })
  await ui.settle()
  expect(ui.el.querySelector('[aria-label="Loading chats"]')).toBeNull()
  expect(ui.el.textContent).toContain("No Cloud chats yet.")
  await ui.click("Start a Cloud chat")
  expect(ui.el.querySelector('input[aria-label="Cloud chat name"]')).not.toBeNull()
})

function signedInDirectory() {
  const org = "org_cloud_sidebar"
  const identity = { organizationId: org, principalId: "member_cloud_sidebar" }
  const scope = cloudSessionDraftScope(identity)
  if (!scope) throw new Error("Missing verified Cloud chat scope")
  const previousIdentity = getVerifiedDenIdentity()
  const settings = spyOn(den, "readDenSettings").mockReturnValue({
    ...den.readDenSettings(), baseUrl: "http://localhost", apiBaseUrl: "http://localhost", authToken: "test", activeOrgId: org,
  })
  publishVerifiedDenIdentity(identity)
  const chats = [
    { sessionId: "ses_hover_first", title: "First" },
    { sessionId: "ses_hover_second", title: "Second" },
    { sessionId: "ses_hover_third", title: "Third" },
  ]
  const reads: unknown[][] = []
  const client: Pick<DenClient, "listCloudChats" | "createCloudChat" | "remoteSessionAction"> = {
    async listCloudChats() { return { chats, nextCursor: null } },
    async createCloudChat() { throw new Error("Unexpected create") },
    async remoteSessionAction(requestOrg, action, input) {
      reads.push([requestOrg, action, input])
      const chat = chats.find(row => row.sessionId === input.sessionId)
      if (!chat) throw new Error("Unexpected chat read")
      return { target: "cloud", ...chat, messages: [] }
    },
  }
  return {
    reads,
    mount: () => sidebar(client, true, null, { org, scope }),
    read: (sessionId: string) => [org, "read", { sessionId, cloudChat: true, from: "end", limit: 30 }],
    [Symbol.dispose]() {
      settings.mockRestore()
      publishVerifiedDenIdentity(previousIdentity)
    },
  }
}

function pointer(target: HTMLButtonElement, type: string) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", button: 0, isPrimary: true }))
}

async function waitForHover() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 125)) })
}

test("idle rows do not preload and only a deliberate hover warms its Cloud chat", async () => {
  using directory = signedInDirectory()
  await using ui = await directory.mount()
  await ui.settle()
  const first = ui.button("First")
  const second = ui.button("Second")
  expect(ui.button("Third")).toBeDefined()
  if (!first || !second) throw new Error("Missing Cloud chat rows")
  await waitForHover()
  expect(directory.reads).toEqual([])

  await act(async () => {
    pointer(first, "pointerover")
    pointer(first, "pointerout")
  })
  await waitForHover()
  expect(directory.reads).toEqual([])

  await act(async () => pointer(second, "pointerover"))
  const earlyReads = await new Promise(resolve => setTimeout(() => resolve(directory.reads.length), 30))
  expect(earlyReads).toBe(0)
  await waitForHover()
  expect(directory.reads).toEqual([directory.read("ses_hover_second")])
  expect(ui.opened).toEqual([])
})

test("keyboard focus and pointer down each warm a Cloud chat before click", async () => {
  using directory = signedInDirectory()
  await using ui = await directory.mount()
  await ui.settle()
  const first = ui.button("First")
  const second = ui.button("Second")
  if (!first || !second) throw new Error("Missing Cloud chat rows")

  await act(async () => first.focus())
  expect(directory.reads).toEqual([directory.read("ses_hover_first")])
  expect(ui.opened).toEqual([])

  await act(async () => pointer(second, "pointerdown"))
  expect(directory.reads).toEqual([directory.read("ses_hover_first"), directory.read("ses_hover_second")])
  expect(ui.opened).toEqual([])
  await ui.click("Second")
  expect(ui.opened).toEqual(["cloud:ses_hover_second"])
  expect(directory.reads).toEqual([directory.read("ses_hover_first"), directory.read("ses_hover_second")])
})
