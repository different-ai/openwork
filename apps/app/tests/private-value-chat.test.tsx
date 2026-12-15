import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act } from "react"
import type { Root } from "react-dom/client"
import type { PrivateValueChatState, PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import type { QueryClient as Client } from "@tanstack/react-query"

let createRoot: typeof import("react-dom/client")["createRoot"]
let queries: typeof import("@tanstack/react-query")
let PrivateValueKeysPill: typeof import("../src/react-app/domains/session/computer/private-value-keys-pill")["PrivateValueKeysPill"]
let PrivateValueReceipts: typeof import("../src/react-app/domains/session/computer/private-value-receipts")["PrivateValueReceipts"]
let ComputerBridge: typeof import("../src/react-app/domains/session/computer/computer-store")["ComputerBridge"]
const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
let root: Root | null
let client: Client
let restoreBrowserLayout: (() => void) | undefined
beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" })
  const layout = await import(Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", Bun.resolveSync("@base-ui/react/popover", import.meta.dir)))
  const browserLayout = (await import("react")).useLayoutEffect
  if (layout.useIsoLayoutEffect !== browserLayout) {
    const hook = spyOn(layout, "useIsoLayoutEffect").mockImplementation(browserLayout)
    restoreBrowserLayout = () => hook.mockRestore()
  }
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  createRoot = (await import("react-dom/client")).createRoot
  queries = await import("@tanstack/react-query")
  PrivateValueKeysPill = (await import("../src/react-app/domains/session/computer/private-value-keys-pill")).PrivateValueKeysPill
  PrivateValueReceipts = (await import("../src/react-app/domains/session/computer/private-value-receipts")).PrivateValueReceipts
  ComputerBridge = (await import("../src/react-app/domains/session/computer/computer-store")).ComputerBridge
})
afterAll(async () => { restoreBrowserLayout?.(); if (ownedDom) await GlobalRegistrator.unregister() })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  client.clear()
  document.body.innerHTML = ""
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
})
const by = { layer: "member", name: "You" } as const
function receipt(id: string, state: PrivateValueReceipt["state"], action: PrivateValueReceipt["action"], offer: PrivateValueReceipt["offer"], decided: string): PrivateValueReceipt {
  return { id, state, action, offer, decided, sessionId: "example", at: 1000, secrets: ["DEPLOY_TOKEN"], place: action === "run" ? "deploy.sh" : "api.example.com", by, automatic: state === "used", done: null }
}
const base: PrivateValueChatState = {
  enabled: true, handsOff: { on: false, available: true },
  keys: [{ id: "one", secret: "DEPLOY_TOKEN", scope: "chat", place: "Programs in this chat", by: "You", uses: 3, stoppable: true }, { id: "two", secret: "BUILD_TOKEN", scope: "organization", place: "api.example.com", by: "Engineering", uses: 1, stoppable: false }],
  receipts: [receipt("one", "used", "run", "stop", "Allowed by you for this chat"), { ...receipt("two", "used", "send", "ask_next_time", "Allowed by Engineering"), failed: true }, receipt("three", "approved", "fill", null, "You allowed once"), receipt("four", "blocked", "run", "request_access", "Support blocks this"), receipt("five", "declined", "run", null, "You said no")],
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5))
const settle = async () => { await act(tick) }
const id = (name: string) => document.querySelector<HTMLElement>(`[data-testid="session-private-value-${name}"]`)
async function click(el: HTMLElement | null | undefined) { expect(el).toBeTruthy(); await act(async () => el?.click()); await settle() }
async function mount(initial: PrivateValueChatState = base, options: { fail?: boolean; web?: boolean; subscribe?: boolean } = {}) {
  let state = structuredClone(initial)
  const calls: unknown[][] = []
  let notify: ((payload: { sessionId: string }) => void) | undefined
  let cleanups = 0
  if (!options.web) Reflect.set(window, "__OPENWORK_ELECTRON__", {
    computer: { onPrivateValues: (cb: typeof notify) => { notify = cb; return () => { cleanups++ } }, onRequest: () => () => { cleanups++ } },
    invokeDesktop: async (command: string, ...args: unknown[]) => {
      calls.push([command, ...args])
      if (command === "computerPrivateValueChat") return state
      if (options.fail) return { ok: false }
      if (command === "computerSetPrivateValueHandsOff") state = { ...state, handsOff: { ...state.handsOff, on: args[1] === true } }
      if (command === "computerStopPrivateValueKey") state = { ...state, keys: state.keys.filter((key) => key.id !== args[1]) }
      if (command === "computerPrivateValueReceiptAction") state = { ...state, receipts: state.receipts.map((r) => r.id !== args[1] ? r : { ...r, done: args[2] === "stop" ? "stopped" : args[2] === "request_access" ? "requested" : args[2] === "ask_next_time" ? "asking" : null }) }
      return { ok: true }
    },
  })
  client = new queries.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const QueryClientProvider = queries.QueryClientProvider
  const el = document.createElement("div")
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root?.render(<QueryClientProvider client={client}>
    {options.subscribe && <ComputerBridge />}<PrivateValueReceipts sessionId="example" /><PrivateValueKeysPill sessionId="example" />
  </QueryClientProvider>))
  await settle()
  return { calls, push: (sessionId: string) => notify?.({ sessionId }), cleanups: () => cleanups }
}

test("receipts say what happened and who decided; their single action changes the same row", async () => {
  const { calls } = await mount()
  const rows = [...id("receipts")?.querySelectorAll<HTMLElement>('[data-testid="session-private-value-receipt"]') ?? []]
  expect(rows.map((row) => row.dataset.state)).toEqual(["used", "used", "approved", "blocked", "declined"])
  const sentences = ["Used DEPLOY_TOKEN to run deploy.sh", "Used DEPLOY_TOKEN to send a request to api.example.com (it did not finish)", "Used DEPLOY_TOKEN to fill a field on api.example.com", "DEPLOY_TOKEN was not used", "DEPLOY_TOKEN was not used"]
  for (const [index, row] of rows.entries()) {
    expect(row.textContent).toContain(sentences[index])
    expect(row.textContent).toContain(base.receipts[index]?.decided)
    expect(row.querySelector("time")?.dateTime).toBe(new Date(1000).toISOString())
  }
  expect(rows.map((row) => row.querySelector("button")?.textContent)).toEqual(["Stop allowing", "Ask me next time", undefined, "Request access", undefined])
  for (const [i, action, result] of [[0, "stop", "Stopped. You will be asked next time."], [1, "ask_next_time", "You will be asked next time."], [3, "request_access", "Access requested."]] as const) {
    const row = rows[i]
    await click(row?.querySelector("button"))
    expect(calls).toContainEqual(["computerPrivateValueReceiptAction", "example", base.receipts[i]?.id, action])
    expect(row?.querySelector('[role="status"]')?.textContent).toBe(result)
  }
  expect(rows[3]?.querySelector("button")?.textContent).toBe("Undo")
  await click(rows[3]?.querySelector("button"))
  expect(calls).toContainEqual(["computerPrivateValueReceiptAction", "example", "four", "undo"])
  expect(rows[3]?.querySelector("button")?.textContent).toBe("Request access")
})

test("the thread keeps only the receipts that still need the person", async () => {
  const { staysInThread, receiptsByTurn } = await import("../src/react-app/domains/session/surface/compact-activity")
  const { groupMessages } = await import("../src/components/chat/utils")
  const items = groupMessages([{ id: "turn", role: "assistant", parts: [{ type: "text", text: "Done" }], metadata: { opencode: { created: 500 } } }], "ready")
  const { turns, unassigned } = receiptsByTurn(items, base.receipts)
  expect(turns.get("turn")?.map(r => r.id)).toEqual(["one", "two", "three", "five"])
  expect(unassigned.map(r => r.id)).toEqual(["four"])
  expect(base.receipts.filter(staysInThread).map((r) => r.id)).toEqual(["four"])
  expect(staysInThread({ ...base.receipts[3]!, done: "requested" })).toBe(false)
  expect(staysInThread({ ...base.receipts[3]!, offer: null })).toBe(false)
  expect(staysInThread({ ...base.receipts[0]!, done: "stopped" })).toBe(false)
})

test("matching uses keep the newest visible and different outcomes stay separate", async () => {
  const first = receipt("first", "used", "run", "stop", "Allowed for this chat")
  await mount({ ...base, receipts: [first, { ...first, id: "next", at: 2000 }, { ...first, id: "failed", failed: true }] })
  expect(id("receipts")?.querySelector("summary")?.textContent).toBe("1 earlier use")
  expect(id("receipts")?.querySelector("time")?.dateTime).toBe(new Date(2000).toISOString())
  expect(id("receipts")?.querySelector<HTMLTimeElement>("details time")?.dateTime).toBe(new Date(1000).toISOString())
  expect(id("receipts")?.lastElementChild?.textContent).toContain("did not finish")
})

test("a refused action reports a failure without claiming the change was saved", async () => {
  await mount(base, { fail: true })
  await click(id("receipt-action"))
  expect(id("receipt")?.querySelector('[role="alert"]')?.textContent).toBe("That wasn't saved.")
  expect(id("receipt-action")?.textContent).toBe("Stop allowing")
})

test("the composer pill lists keys, stops the selected one, and changes hands-off in this chat", async () => {
  const { calls } = await mount()
  expect(id("pill")?.textContent).toBe("2 keys")
  await click(id("pill"))
  const keys = [...document.querySelectorAll('[data-testid="session-private-value-key"]')]
  expect(keys.map((key) => key.querySelector("code")?.textContent)).toEqual(["DEPLOY_TOKEN", "BUILD_TOKEN"])
  expect(keys[0]?.textContent).toContain("used 3 times")
  expect(keys[1]?.textContent).toContain("Allowed by Engineering, used 1 time")
  expect(keys[1]?.querySelector("button")).toBeNull()
  await click(id("key-stop"))
  expect(calls).toContainEqual(["computerStopPrivateValueKey", "example", "one"])
  expect(id("pill")?.textContent).toBe("1 key")
  await click(id("hands-off"))
  expect(calls).toContainEqual(["computerSetPrivateValueHandsOff", "example", true])
  expect(id("hands-off")?.getAttribute("aria-checked")).toBe("true")
  expect(id("pill")?.textContent).toBe("Hands-off")
})

test("a locked hands-off switch stays visible, off, and disabled, with the reason", async () => {
  const lockedReason = "Everyone at Acme asks you every time."
  const { calls } = await mount({ ...base, handsOff: { on: true, available: false, lockedReason } })
  await click(id("pill"))
  expect(id("hands-off")?.getAttribute("aria-checked")).toBe("false")
  expect(id("hands-off")?.hasAttribute("disabled") || id("hands-off")?.getAttribute("aria-disabled") === "true").toBe(true)
  expect(id("hands-off-lock")?.textContent).toBe(lockedReason)
  await click(id("hands-off"))
  expect(calls.some(([command]) => command === "computerSetPrivateValueHandsOff")).toBe(false)
})

for (const mode of ["disabled", "empty", "web"]) test(`no chat controls when ${mode}`, async () => {
  await mount(mode === "empty" ? { ...base, keys: [], receipts: [] } : { ...base, enabled: false }, { web: mode === "web" })
  expect(id("receipts")).toBeNull()
  expect(id("pill")).toBeNull()
  if (mode === "web") expect(client.getQueriesData({ queryKey: ["private-value-chat", "example"] })[0]?.[1]).toMatchObject({ enabled: false })
})

test("a push invalidates the affected chat or all chats, never an unrelated session, and both listeners are removed", async () => {
  const { calls, push, cleanups } = await mount(base, { subscribe: true })
  const reads = () => calls.filter(([command]) => command === "computerPrivateValueChat").length
  expect(reads()).toBe(1)
  for (const [sessionId, count] of [["other", 1], ["example", 2], ["", 3]] as const) {
    await act(async () => push(sessionId))
    expect(reads()).toBe(count)
  }
  await act(async () => root?.unmount())
  root = null
  expect(cleanups()).toBe(2)
})
