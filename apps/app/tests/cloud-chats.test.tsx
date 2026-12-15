import { afterAll, beforeAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import type { DenClient } from "../src/app/lib/den"
import type { CloudChat } from "@openwork/types/den/remote-sessions"
import { clearRemoteHelperOrigins, remoteHelperOrigin } from "../src/react-app/domains/session/remote-threads/remote-helper-navigation"

const owned = !GlobalRegistrator.isRegistered && typeof document === "undefined"
beforeAll(() => {
  if (owned) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
})
afterAll(async () => { if (owned) await GlobalRegistrator.unregister() })

async function sidebar(client: Pick<DenClient, "listCloudChats" | "createCloudChat">, standalone = false) {
  const { CloudChatSection } = await import("../src/react-app/domains/session/sidebar/cloud-chats")
  const { SidebarProvider } = await import("../src/components/ui/sidebar")
  const cache = new QueryClient()
  const el = document.createElement("div")
  document.body.append(el)
  const root = (await import("react-dom/client")).createRoot(el)
  const opened: string[] = []
  await act(async () => root.render(<QueryClientProvider client={cache}><SidebarProvider>
    <CloudChatSection client={client} scope="member-a" org="org" activeId="remote:cloud:ses_1" standalone={standalone} onOpen={key => opened.push(key)} />
  </SidebarProvider></QueryClientProvider>))
  const button = (label: string) => Array.from(el.querySelectorAll("button")).find(b => b.textContent?.trim() === label || b.ariaLabel === label || b.getAttribute("aria-label") === label)
  const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  async function click(label: string) {
    const target = button(label)
    if (!target) throw new Error(`Missing ${label}: ${el.textContent}`)
    await act(async () => target.click())
    await settle()
  }
  async function nameChat(title: string) {
    await click("New Cloud chat")
    const input = el.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, title)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  return { el, opened, click, button, nameChat, settle, async [Symbol.asyncDispose]() {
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
