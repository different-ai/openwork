import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { CLOUD_ENGINE_PATH, registerCloudEngine } from "../src/react-app/kernel/cloud-engine"
import type { NativeContextMenuRequest } from "../src/app/lib/desktop-types"

const owned = !GlobalRegistrator.isRegistered && typeof document === "undefined"
beforeAll(() => {
  if (owned) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
})
afterAll(async () => { if (owned) await GlobalRegistrator.unregister() })

function find(selector: string, label?: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find(node => !label || node.textContent?.trim() === label)
}

async function click(selector: string, label?: string) {
  const target = find(selector, label)
  if (!target) throw new Error(`Missing ${label ?? selector}`)
  await act(async () => { target.click(); await Bun.sleep(15) })
}

async function sidebar(connected = true) {
  const { CloudChatSection, applyCloudChatUpdate } = await import("../src/react-app/domains/session/sidebar/cloud-chats")
  const { SidebarProvider } = await import("../src/components/ui/sidebar")
  const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
  const { toast } = await import("../src/components/ui/sonner")
  const engine = { baseUrl: `http://localhost${CLOUD_ENGINE_PATH}`, orgId: "org", scope: "cloud:org", token: "test" }
  const updated = Date.now() - 7 * 60_000
  const session = { id: "ses_travel", title: "Travel", time: { updated, archived: 0 } }
  const older = { id: "ses_old", title: "Old notes", time: { updated, archived: updated } }
  const menus: NativeContextMenuRequest[] = []
  const patches: Array<{ title?: string; archived?: boolean }> = []
  let directoryReads = 0
  let selection: string | null = null
  let responseGate: Promise<boolean> | undefined
  const unregister = connected ? registerCloudEngine(engine) : () => undefined
  const toastError = spyOn(toast, "error")
  const request = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(new Headers(init?.headers).get("x-openwork-org-id")).toBe(engine.orgId)
    if (url.pathname.endsWith("/api/info")) return Response.json({ data: { version: "unknown" } })
    if (url.pathname.endsWith("/api/session")) {
      const rows = [session, older].filter(chat => Boolean(chat.time.archived) === (url.searchParams.get("archived") === "true"))
      return Response.json({ data: [...rows, { id: "ses_extra", title: "Native-only subchat", parentID: session.id, time: { updated } }] })
    }
    if (input instanceof Request && input.method === "PATCH" && url.pathname.endsWith(`/api/session/${session.id}`)) {
      const patch = await input.json()
      patches.push(patch)
      if (responseGate && !await responseGate) return Response.json({ error: "Not saved" }, { status: 500 })
      if (typeof patch.title === "string") session.title = patch.title
      if (typeof patch.archived === "boolean") session.time.archived = patch.archived ? Date.now() : 0
      return Response.json({ data: session })
    }
    throw new Error(`Unexpected request: ${url.pathname}`)
  })
  const platform = { ...createDefaultPlatform(), showContextMenu: async (menu: NativeContextMenuRequest) => {
    menus.push(menu)
    return selection
  } }
  const cache = new QueryClient()
  const client = {
    async listCloudChats() {
      directoryReads++
      return { chats: session.time.archived ? [] : [{ title: session.title, sessionId: session.id, hasOpenWebCodingTask: connected }, { title: "Den only", sessionId: "ses_den" }], nextCursor: null }
    },
    async createCloudChat() { throw new Error("Unexpected create") },
  }
  const el = document.createElement("div")
  document.body.append(el)
  const root = (await import("react-dom/client")).createRoot(el)
  const settle = () => act(async () => { await Bun.sleep(15) })
  await act(async () => root.render(<QueryClientProvider client={cache}><PlatformProvider value={platform}><SidebarProvider>
    <CloudChatSection standalone client={client} scope="member" org="org" engine={connected ? engine : null} onOpen={() => undefined} />
  </SidebarProvider></PlatformProvider></QueryClientProvider>))
  await settle()
  await settle()
  const row = (title: string) => [...el.querySelectorAll<HTMLElement>('[data-session-row-layout="list"]')]
    .find(node => node.getAttribute("title") === title)
  return {
    row, menus, patches, toastError, settle,
    reads: () => directoryReads,
    async renameFromEngine(title: string) {
      await act(async () => {
        applyCloudChatUpdate(cache, "member", engine, session.id, { title })
        await Bun.sleep(15)
      })
    },
    deferWrites: (gate: Promise<boolean> | undefined) => { responseGate = gate },
    async context(title: string, choose: string | null = null) {
      const node = row(title)
      if (!node) throw new Error(`Missing ${title} row`)
      selection = choose
      await act(async () => {
        node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 2 }))
        await Bun.sleep(15)
      })
    },
    async rename(title: string) {
      const input = document.querySelector("#rename-session-title")
      if (!(input instanceof HTMLInputElement)) throw new Error("Missing rename dialog")
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, title)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await click('[role="dialog"] button', "Save")
    },
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount())
      cache.clear()
      el.remove()
      unregister()
      request.mockRestore()
      toastError.mockRestore()
    },
  }
}

test("Cloud row menu and right-click offer Desktop actions without grouping; engine times only decorate Den chats", async () => {
  await using ui = await sidebar()
  expect(ui.row("Travel")?.querySelector("[data-session-activity-time]")?.textContent).toBe("7m")
  expect(ui.row("Den only")?.querySelector("[data-session-activity-time]")).toBeNull()
  expect(ui.row("Native-only subchat")).toBeUndefined()
  await click('[data-testid="session-actions-ses_travel"]')
  expect(find('[role="menuitem"]', "Rename session")).toBeDefined()
  expect(find('[role="menuitem"]', "Archive session")).toBeDefined()
  expect(find('[role="menuitem"]', "Move to group")).toBeUndefined()
  await click('[role="menuitem"]', "Rename session")
  await ui.rename("  Summer trip  ")
  expect(ui.row("Summer trip")).toBeDefined()
  expect(ui.reads()).toBeGreaterThan(1)
  const gate = Promise.withResolvers<boolean>()
  ui.deferWrites(gate.promise)
  await ui.context("Summer trip", "rename")
  expect(ui.menus[0]?.items).toContainEqual(expect.objectContaining({ id: "original", label: "Continue coding in original Web chat" }))
  expect(ui.menus[0]?.items).toContainEqual(expect.objectContaining({ id: "archive", label: "Archive session" }))
  await ui.rename("Not saved")
  expect(ui.row("Not saved")).toBeDefined()
  gate.resolve(false)
  await ui.settle()
  expect(ui.row("Not saved")).toBeUndefined()
  expect(ui.row("Summer trip")).toBeDefined()
  expect(ui.patches).toEqual([{ title: "Summer trip" }, { title: "Not saved" }])
  expect(ui.toastError).toHaveBeenCalledWith("Couldn’t rename session. Try again.")
})

test("a live engine title updates the directory, thread and remembered origin before another Den read", async () => {
  await using ui = await sidebar()
  const { useRemoteThreadStore } = await import("../src/react-app/domains/session/remote-threads/remote-thread-store")
  const { remoteHelperOrigin } = await import("../src/react-app/domains/session/remote-threads/remote-helper-navigation")
  const sessionId = "ses_travel"
  const key = `cloud:${sessionId}`
  await act(async () => ui.row("Travel")?.click())
  const seed = remoteHelperOrigin(key, "member")
  if (!seed) throw new Error("Missing remembered Cloud chat")
  const status = {
    ref: sessionId, changed: true, version: "v1", state: "idle", target: "cloud", sessionId, workspaceId: null,
    waitingFor: null, title: "Travel", computerId: null, computerLabel: null, pending: null, observedAt: 1,
    messageCount: null, preview: null, error: null,
  } as const
  const saved = useRemoteThreadStore.getState().threads
  try {
    await act(async () => useRemoteThreadStore.setState({ threads: { ...saved, [key]: {
      start: seed.start, organizationId: "org", owners: {}, status, version: status.version, viewers: 1,
      lastViewedAt: 1, firstSeenAt: 1, checkedAt: 1, activeSince: null, stale: false, followedUpAt: null, followUpVersion: null, revivedAt: null,
    } } }))
    await ui.renameFromEngine("Summer trip")
    await act(async () => useRemoteThreadStore.getState().apply({ threads: [{ ...status, version: "v2" }], retryAfterMs: null }, [key], 2))
    expect(ui.row("Summer trip")).toBeDefined()
    expect(useRemoteThreadStore.getState().threads[key]?.start.title).toBe("Summer trip")
    expect(useRemoteThreadStore.getState().threads[key]?.status?.title).toBe("Summer trip")
    expect(remoteHelperOrigin(key, "member")?.start.title).toBe("Summer trip")
    expect(ui.reads()).toBe(1)
  } finally {
    await act(async () => useRemoteThreadStore.setState({ threads: saved }))
  }
})

test("archive waits for native confirmation and the archived disclosure can restore Den chats", async () => {
  await using ui = await sidebar()
  const gate = Promise.withResolvers<boolean>()
  ui.deferWrites(gate.promise)
  await ui.context("Travel", "archive")
  expect(ui.row("Travel")).toBeDefined()
  gate.resolve(true)
  await ui.settle()
  expect(ui.row("Travel")).toBeUndefined()
  await click("button", "Archived")
  expect(ui.row("Old notes")).toBeDefined()
  expect(ui.row("Travel")?.closest("ul")?.getAttribute("aria-label")).toBe("Archived")
  expect(ui.row("Native-only subchat")).toBeUndefined()
  await ui.context("Travel", "archive")
  expect(ui.menus[1]?.items).toContainEqual(expect.objectContaining({ id: "archive", label: "Unarchive session" }))
  expect(ui.row("Travel")?.closest("ul")?.getAttribute("aria-label")).toBe("Conversations")
  expect(ui.patches).toEqual([{ archived: true }, { archived: false }])
})

test("a rejected archive keeps the chat in the Den list and reports the failure", async () => {
  await using ui = await sidebar()
  ui.deferWrites(Promise.resolve(false))
  await ui.context("Travel", "archive")
  expect(ui.row("Travel")?.closest("ul")?.getAttribute("aria-label")).toBe("Conversations")
  expect(ui.toastError).toHaveBeenCalledWith("Couldn't archive session")
  expect(ui.reads()).toBe(1)
})

test("Cloud rows retain pin and unread actions with no engine and offer no native edits", async () => {
  await using ui = await sidebar(false)
  await ui.context("Travel")
  expect(ui.menus[0]?.items).toContainEqual(expect.objectContaining({ id: "pin" }))
  expect(ui.menus[0]?.items).toContainEqual(expect.objectContaining({ id: "read" }))
  expect(ui.menus[0]?.items).not.toContainEqual(expect.objectContaining({ id: "original" }))
  expect(ui.menus[0]?.items).not.toContainEqual(expect.objectContaining({ id: "rename" }))
  expect(ui.menus[0]?.items).not.toContainEqual(expect.objectContaining({ id: "archive" }))
  expect(find("button", "Archived")).toBeUndefined()
  expect(ui.row("Travel")?.querySelector("[data-session-activity-time]")).toBeNull()
})
