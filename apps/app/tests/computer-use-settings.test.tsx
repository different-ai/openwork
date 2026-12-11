/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { Root } from "react-dom/client"
import type { ComputerStatus, PrivateValueSettings } from "@openwork/types/desktop-ipc"

let createRoot: typeof import("react-dom/client")["createRoot"]
let ComputerUseSettings: typeof import("../src/react-app/domains/settings/pages/computer-use-view")["ComputerUseSettings"]
let PrivateValues: typeof import("../src/react-app/domains/settings/pages/computer-use-view")["PrivateValues"]
const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
let root: Root | null = null
let userAgent: PropertyDescriptor | undefined
beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  // System permissions are shown only on a Mac.
  userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent")
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })
  createRoot = (await import("react-dom/client")).createRoot
  ;({ ComputerUseSettings, PrivateValues } = await import("../src/react-app/domains/settings/pages/computer-use-view"))
})
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  document.body.innerHTML = ""
})
afterAll(async () => {
  if (userAgent) Object.defineProperty(navigator, "userAgent", userAgent)
  else Reflect.deleteProperty(navigator, "userAgent")
  if (ownedDom) await GlobalRegistrator.unregister()
})

const mac = { enabled: true, entry: { name: "OpenWork Computer Use", ours: true }, targetId: "local", targets: [{ id: "local", label: "This Mac", placement: "local" }], placement: "local" } satisfies Partial<ComputerStatus>

async function render(read: () => ComputerStatus | Promise<ComputerStatus>, enabled = true) {
  const calls: string[] = []
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: async (command: string) => {
    calls.push(command)
    if (command === "computerStatus") return read()
    if (command === "computerListFileGrants") return { enabled: false, grants: [] }
    return { setupId: "setup" }
  } })
  const element = document.createElement("div")
  document.body.append(element)
  root = createRoot(element)
  await act(async () => root?.render(<QueryClientProvider client={new QueryClient()}><ComputerUseSettings enabled={enabled} /></QueryClientProvider>))
  return { element, calls }
}
const state = (element: Element, id: string) => element.querySelector(`[data-testid="settings-computer-${id}"]`)?.getAttribute("data-state")

test("setup names the one permission left, counts what is on and offers only that pane", async () => {
  const { element, calls } = await render(() => ({ ...mac, readiness: "setup-required", detail: "Open setup to review access.", permissions: { accessibility: true, screenRecording: false } }))
  expect(state(element, "status")).toBe("setup-required")
  expect(element.textContent).toContain("Turn on Screen Recording below.")
  expect(element.textContent).not.toContain("Open setup to review access.")
  expect(element.textContent).toContain("1 of 2 on")
  expect(state(element, "permission-accessibility")).toBe("done")
  expect(state(element, "permission-screenRecording")).toBe("todo")
  expect(element.querySelector('[data-testid="settings-computer-entry"]')?.textContent).toBe("OpenWork Computer Use")
  const buttons = [...element.querySelectorAll("button")].map((button) => button.textContent)
  expect(buttons).toEqual(["Open Screen Recording"])
  await act(async () => element.querySelector<HTMLButtonElement>("button")?.click())
  expect(calls).toContain("computerSetup")
  expect(state(element, "permission-screenRecording")).toBe("waiting")
  expect(element.textContent).toContain("Waiting for macOS")
})

test("ready speaks for every chat, not the helper's one-chat wording, and leaves nothing to open", async () => {
  const { element } = await render(() => ({ ...mac, readiness: "ready", detail: "Allow this chat to use supported apps.", permissions: { accessibility: true, screenRecording: true } }))
  expect(state(element, "status")).toBe("ready")
  expect(element.textContent).toContain("Every chat can use apps on this computer.")
  expect(element.textContent).not.toContain("Allow this chat")
  expect(element.textContent).toContain("2 of 2 on")
  expect(element.querySelector("button")).toBeNull()
})

test("a computer that cannot be set up shows the helper's reason and no macOS permissions", async () => {
  const { element } = await render(() => ({ ...mac, readiness: "unsupported", detail: "This Mac requires macOS 14 or later for Computer Use." }))
  expect(state(element, "status")).toBe("unsupported")
  expect(element.textContent).toContain("This Mac requires macOS 14 or later")
  expect(element.textContent).not.toContain("macOS permissions")
})

test("a failed check is reported as unavailable with its cause, never as a permission state", async () => {
  const { element } = await render(() => { throw new Error("The helper did not answer.") })
  expect(state(element, "status")).toBe("unavailable")
  expect(element.textContent).toContain("Couldn't check this computer. The helper did not answer.")
  expect(element.querySelector('[data-testid^="settings-computer-permission-"]')).toBeNull()
})

test("while the first check runs the summary holds its place without claiming a state", async () => {
  const { element } = await render(() => new Promise<ComputerStatus>(() => {}))
  expect(state(element, "status")).toBe("checking")
  expect(element.querySelector('[data-testid="settings-computer-status"]')?.textContent).toBe("Checking")
  expect(element.textContent).not.toContain("Ready")
})

test("turned off, the page says so and asks the helper nothing", async () => {
  const { element, calls } = await render(() => { throw new Error("must not be read") }, false)
  expect(element.textContent).toContain("Computer use isn't turned on in this app.")
  expect(element.querySelector('[data-testid="settings-computer-status"]')).toBeNull()
  expect(calls).not.toContain("computerStatus")
})

const NOTHING_SET: PrivateValueSettings = { enabled: true, switches: { commands: true, paste: true, keep: true }, organization: { fills: null, commands: null, runs: null, paste: null }, always: [], kept: [], remembered: [],
  ask: { dial: "per_chat", max: "remember" }, secrets: [], activity: [], terminal: { kept: false, programs: [], commands: [] }, recent: [] }

/** The list is read through the query cache, which tells React on a later tick than the click that caused it. */
async function settled(action: () => void) {
  await act(async () => action())
  for (let tick = 0; tick < 5; tick++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

async function renderValues(initial: PrivateValueSettings | Error) {
  let current = initial
  const calls: unknown[][] = []
  const listeners = new Set<(payload: { sessionId: string }) => void>()
  Reflect.set(window, "__OPENWORK_ELECTRON__", { computer: { onPrivateValues: (notify: (payload: { sessionId: string }) => void) => {
    listeners.add(notify)
    return () => listeners.delete(notify)
  } }, invokeDesktop: async (command: string, ...args: unknown[]) => {
    calls.push([command, ...args])
    if (current instanceof Error) throw current
    if (command === "computerSetPrivateValueSwitch") current = { ...current, switches: { ...current.switches, [String(args[0])]: args[1] === true } }
    if (command === "computerSetPrivateValueAsk" && (args[0] === "every_time" || args[0] === "per_chat" || args[0] === "remember")) current = { ...current, ask: { ...current.ask, dial: args[0] } }
    if (command === "computerRemovePrivateValue") current = { ...current,
      secrets: current.secrets.map((secret) => args[0] === "ask_anyway" && args[1] === secret.id ? { ...secret, askAnyway: undefined } : { ...secret, uses: secret.uses.filter((use) => use.id !== args[1]) }),
      terminal: { ...current.terminal, programs: current.terminal.programs.filter((entry) => entry.id !== args[1]), commands: current.terminal.commands.filter((entry) => entry.id !== args[1]) } }
    return command === "computerListPrivateValues" ? current : { ok: true }
  } })
  const element = document.createElement("div")
  document.body.append(element)
  root = createRoot(element)
  await settled(() => root?.render(<QueryClientProvider client={new QueryClient()}><PrivateValues /></QueryClientProvider>))
  const row = (name: string) => element.querySelector<HTMLElement>(`[data-testid="settings-private-values-${name}"]`)
  const toggle = (name: string) => row(name)?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
  const locked = (name: string) => toggle(name)?.hasAttribute("data-disabled") ?? null
  return { element, calls, row, toggle, locked, set: (next: PrivateValueSettings | Error) => { current = next }, notify: (sessionId: string) => listeners.forEach((listener) => listener({ sessionId })) }
}

test("private values are not shown until the app is told they are on, or when it cannot tell", async () => {
  for (const state of [{ ...NOTHING_SET, enabled: false }, new Error("offline")]) {
    const { element } = await renderValues(state)
    expect(element.textContent).toBe("")
    expect(element.querySelector('[role="switch"]')).toBeNull()
    await act(async () => root?.unmount())
  }
})

test("the three switches show what is on, and turning one off tells the app and reads the answer back", async () => {
  const { element, calls, toggle, locked } = await renderValues(NOTHING_SET)
  expect(element.textContent).toContain("Where values come from")
  expect(["commands", "paste", "keep"].map((name) => toggle(name)?.getAttribute("aria-checked"))).toEqual(["true", "true", "true"])
  expect(element.querySelector('[data-testid="settings-private-values-organization"]')).toBeNull()
  expect(element.textContent).not.toContain("Set by your organization")
  await settled(() => toggle("paste")?.click())
  expect(calls).toContainEqual(["computerSetPrivateValueSwitch", "paste", false])
  // Nothing pasted is kept once pasting is off, so that switch is off and cannot be turned on.
  expect(["paste", "keep"].map((name) => toggle(name)?.getAttribute("aria-checked"))).toEqual(["false", "false"])
  expect(locked("keep")).toBe(true)
  expect(locked("commands")).toBe(false)
})

test("what the organization set is locked and says so, and what it blocks reads as off", async () => {
  const { element, toggle, locked, row, calls } = await renderValues({ ...NOTHING_SET, organization: { fills: "ask", commands: "limited", runs: null, paste: "blocked" } })
  expect(element.querySelector('[data-testid="settings-private-values-organization"]')?.textContent).toBe("Your organization asks you before every fill, so Always isn't offered.")
  expect([locked("commands"), locked("paste"), locked("keep")]).toEqual([false, true, true])
  expect(["paste", "keep"].map((name) => toggle(name)?.getAttribute("aria-checked"))).toEqual(["false", "false"])
  expect(row("commands")?.textContent).toContain("Some commands are set by your organization")
  expect(row("paste")?.textContent).toContain("Set by your organization")
  await settled(() => toggle("paste")?.click())
  expect(calls.filter(([command]) => command === "computerSetPrivateValueSwitch")).toEqual([])
})

test("a website block says so and locks no switch: commands and pasting are still used for programs, so they stay the person's to turn off", async () => {
  const { element, toggle, locked, calls } = await renderValues({ ...NOTHING_SET, organization: { fills: "blocked", commands: null, runs: null, paste: null } })
  expect(element.querySelector('[data-testid="settings-private-values-organization"]')?.textContent).toBe("Your organization blocks filling private values on websites.")
  expect(["commands", "paste", "keep"].map((name) => [toggle(name)?.getAttribute("aria-checked"), locked(name)])).toEqual([["true", false], ["true", false], ["true", false]])
  await settled(() => toggle("commands")?.click())
  expect(calls).toContainEqual(["computerSetPrivateValueSwitch", "commands", false])
  expect(toggle("commands")?.getAttribute("aria-checked")).toBe("false")
})

test("each switch is locked only by the rule that decides the same thing, and a block on programs is said", async () => {
  const blockedCommands = await renderValues({ ...NOTHING_SET, organization: { fills: null, commands: "blocked", runs: "blocked", paste: null } })
  expect([blockedCommands.locked("commands"), blockedCommands.locked("paste"), blockedCommands.locked("keep")]).toEqual([true, false, false])
  expect(blockedCommands.element.querySelector('[data-testid="settings-private-values-organization"]')?.textContent).toBe("Your organization blocks giving private values to programs.")
  await act(async () => root?.unmount())
  const both = await renderValues({ ...NOTHING_SET, organization: { fills: "limited", commands: null, runs: "limited", paste: null } })
  expect(both.element.querySelector('[data-testid="settings-private-values-organization"]')?.textContent)
    .toBe("Your organization limits the websites private values can be filled on. Your organization limits the programs private values can be given to.")
})

test("the saved ask choice is selected, and each new choice is saved then read back", async () => {
  const { row, calls } = await renderValues({ ...NOTHING_SET, ask: { dial: "remember", max: "remember" } })
  const options = [...(row("ask")?.querySelectorAll<HTMLButtonElement>('[data-testid="settings-private-values-ask-option"]') ?? [])]
  expect(options.map((option) => [option.dataset.value, option.textContent])).toEqual([
    ["every_time", "Ask every time"], ["per_chat", "Ask once per chat"], ["remember", "Ask once, then remember"],
  ])
  const selected = () => options.filter((option) => option.getAttribute("aria-pressed") === "true").map((option) => option.dataset.value)
  expect(selected()).toEqual(["remember"])
  expect(row("ask")?.textContent).toContain("The first yes is kept for this workspace or that website until you remove it. A new website still asks.")
  for (const [index, dial, meaning] of [[0, "every_time", "You are asked before each use."], [1, "per_chat", "The first yes in a chat covers that secret for programs in that chat, or for that website. A new website still asks."]] as const) {
    await settled(() => options[index]?.click())
    expect(calls.slice(-2)).toEqual([["computerSetPrivateValueAsk", dial], ["computerListPrivateValues"]])
    expect(selected()).toEqual([dial])
    expect(row("ask")?.textContent).toContain(meaning)
  }
  expect(row("ask-lock")).toBeNull()
})

test("an organization cap is shown even when the saved choice is higher, and a locked choice cannot be saved", async () => {
  const reason = "Everyone at Acme limits approvals to one chat."
  const { row, calls } = await renderValues({ ...NOTHING_SET, ask: { dial: "remember", max: "per_chat", lockedReason: reason } })
  const choice = (value: string) => row("ask")?.querySelector<HTMLButtonElement>(`[data-value="${value}"]`)
  expect(choice("per_chat")?.getAttribute("aria-pressed")).toBe("true")
  expect(choice("remember")?.getAttribute("aria-pressed")).toBe("false")
  expect(choice("remember")?.hasAttribute("data-disabled")).toBe(true)
  expect(choice("remember")?.querySelector("svg")).toBeTruthy()
  expect(row("ask-lock")?.textContent).toBe(reason)
  expect(row("ask-lock")?.querySelector("svg")).toBeTruthy()
  await settled(() => choice("remember")?.click())
  expect(calls.filter(([command]) => command === "computerSetPrivateValueAsk")).toEqual([])
})

test("each secret is listed once, all uses name the place and owner, and each removable kind uses its own command", async () => {
  const items = [
    ["always", "Programs in this workspace", "You", "Stop allowing", "grant"],
    ["chat", "api.example.com", "This chat", "Stop allowing", "grant"],
    ["exact", "billing.example.com", "You", "Stop allowing", "always"],
    ["kept", "accounts.example.com", "You", "Forget", "kept"],
    ["remembered", "Remembered source", "You", "Forget", "remembered"],
  ] as const
  const { row, calls } = await renderValues({ ...NOTHING_SET, secrets: [
    { id: "deploy", name: "DEPLOY_TOKEN", source: "op", uses: items.map(([kind, place, by]) => ({ id: `use-${kind}`, kind, place, by, removable: true, blocked: kind === "exact" })) },
    { id: "release", name: "RELEASE_KEY", source: "op", askAnyway: true, uses: [{ id: "org-1", kind: "organization", place: "releases.example.com", by: "Engineering", removable: false, blocked: false }] },
  ] })
  const secrets = row("secrets")?.querySelectorAll('[data-testid="settings-private-values-secret"]')
  expect(secrets?.length).toBe(2)
  expect(secrets?.[0]?.querySelector("h4")?.textContent).toContain("DEPLOY_TOKEN")
  expect(secrets?.[0]?.textContent).toContain("Source: op")
  expect(secrets?.[0]?.querySelectorAll('[data-testid="settings-private-values-secret-use"]')).toHaveLength(5)
  const use = (kind: string) => row("secrets")?.querySelector(`[data-testid="settings-private-values-secret-use"][data-kind="${kind}"]`)
  expect(use("organization")?.textContent).toContain("Engineering")
  expect(use("organization")?.querySelector("button")).toBeNull()
  expect(use("exact")?.textContent).toContain("Not in force: blocked by your organization")
  expect(use("exact")?.querySelector("svg")).toBeTruthy()
  for (const [kind, place, by, action, removeKind] of items) {
    const button = use(kind)?.querySelector<HTMLButtonElement>('[data-testid="settings-private-values-secret-remove"]')
    expect(use(kind)?.textContent).toContain(place)
    expect(use(kind)?.textContent).toContain(by)
    if (kind === "chat" || kind === "kept") expect(use(kind)?.textContent).toContain("until OpenWork quits")
    expect(button?.textContent).toBe(action)
    expect(button?.getAttribute("aria-label")).toContain("DEPLOY_TOKEN")
    await settled(() => button?.click())
    expect(calls.slice(-2)).toEqual([["computerRemovePrivateValue", removeKind, `use-${kind}`], ["computerListPrivateValues"]])
    expect(use(kind)).toBeNull()
  }
  expect(secrets?.[1]?.textContent).toContain("You chose to be asked every time")
  const clear = secrets?.[1]?.querySelector<HTMLButtonElement>('button[aria-label="Stop asking every time for RELEASE_KEY"]')
  expect(clear?.textContent).toBe("Stop asking every time")
  await settled(() => clear?.click())
  expect(calls).toContainEqual(["computerRemovePrivateValue", "ask_anyway", "release"])
  expect(secrets?.[1]?.textContent).not.toContain("You chose to be asked every time")
  expect(use("organization")?.textContent).toContain("Engineering")
})

test("what the agent's terminal refuses is listed, and only an entry this computer may let back can be removed", async () => {
  const { element, calls } = await renderValues({ ...NOTHING_SET, terminal: { kept: true, setBy: "Everyone",
    programs: [{ id: "p-bw", program: "bw", removable: false }, { id: "p-node", program: "node", general: true, removable: true }],
    commands: [{ id: "c-cat", command: "cat /Users/example/.config/tool/token", removable: false }] } })
  const rows = () => [...element.querySelectorAll<HTMLElement>('[data-testid="settings-private-values-terminal"]')]
  expect(rows().map((row) => [row.getAttribute("data-kind"), row.querySelector("button")?.textContent ?? null])).toEqual([["program", null], ["program", "Remove"], ["command", null]])
  expect(rows()[0]?.textContent).toBe("bwEvery use of this program is refused.Set by your organization")
  expect(rows()[1]?.textContent).toBe("nodeNot refused. An earlier version recorded this general-purpose program whole. Only an exact command it is named with from now on is refused.Remove")
  expect(rows()[2]?.textContent).toBe("cat /Users/example/.config/tool/tokenOnly this command, with these arguments, is refused. Other uses of the program are not.Set by your organization")
  expect(element.querySelector('[data-testid="settings-private-values-terminal-set"]')?.textContent).toBe("Set by your organization (Everyone).")
  await settled(() => rows()[1]?.querySelector("button")?.click())
  expect(calls).toContainEqual(["computerRemovePrivateValue", "source", "p-node"])
  expect(rows().map((row) => row.getAttribute("data-kind"))).toEqual(["program", "command"])
  await act(async () => root?.unmount())
  const allowed = await renderValues({ ...NOTHING_SET, terminal: { kept: false, programs: [{ id: "p-bw", program: "bw", removable: true }], commands: [] } })
  expect(allowed.element.textContent).toContain("Your organization lets the agent run them in its own terminal, so none is refused now.")
  expect(allowed.element.querySelector('[data-testid="settings-private-values-terminal-remove"]')).not.toBeNull()
})

test("activity is newest first and reports where, who decided, and whether each use ran without asking", async () => {
  const events = [["used", "Engineering", "Used"], ["declined", "You", "You said no"], ["blocked", "Finance", "Blocked"], ["off", "You", "Turned off here"], ["failed", "This chat", "Did not finish"]] as const
  const { row } = await renderValues({ ...NOTHING_SET, activity: events.map(([result, by], index) => ({
    id: `use-${index}`, at: index * 60_000, sessionId: "chat-1", secret: "DEPLOY_TOKEN", place: "api.example.com", result, by, automatic: result === "used",
  })) })
  const rows = [...(row("activity")?.querySelectorAll<HTMLElement>('[data-testid="settings-private-values-activity-row"]') ?? [])]
  expect(rows.map((entry) => entry.dataset.result)).toEqual(events.map(([result]) => result).reverse())
  for (const [index, [result, by, wording]] of events.entries()) {
    const entry = rows.find((item) => item.dataset.result === result)
    expect(entry?.querySelector("time")?.getAttribute("datetime")).toBe(new Date(index * 60_000).toISOString())
    expect(entry?.textContent).toContain("DEPLOY_TOKEN")
    expect(entry?.textContent).toContain("api.example.com")
    expect(entry?.textContent).toContain(wording)
    expect(entry?.textContent).toContain(by)
    expect(entry?.textContent?.includes("without asking")).toBe(result === "used")
  }
})

test("a decision in a chat updates the visible settings without waiting for a poll", async () => {
  const { row, set, notify } = await renderValues(NOTHING_SET)
  expect(row("activity-row")).toBeNull()
  set({ ...NOTHING_SET, activity: [{ id: "used", at: 0, sessionId: "chat-1", secret: "DEPLOY_TOKEN", place: "deploy.sh", result: "used", by: "Engineering", automatic: true }] })
  await settled(() => notify("chat-1"))
  expect(row("activity-row")?.textContent).toContain("Engineering allowed this")
  set({ ...NOTHING_SET, enabled: false })
  await settled(() => notify(""))
  expect(row("ask")).toBeNull()
})

test("the empty secrets and activity lists state what is missing", async () => {
  const { row } = await renderValues(NOTHING_SET)
  expect(row("secrets")?.textContent).toContain("Nothing yet. A secret appears here after you allow it for a chat or always.")
  expect(row("activity")?.textContent).toContain("No uses since OpenWork started.")
})

test("a switch that could not be changed says so and stays as it was", async () => {
  const { element, toggle, set } = await renderValues(NOTHING_SET)
  set(new Error("The settings file is locked."))
  await settled(() => toggle("commands")?.click())
  expect(element.querySelector('[role="alert"]')?.textContent).toBe("Couldn't change the setting. Try again. The settings file is locked.")
  expect(toggle("commands")?.getAttribute("aria-checked")).toBe("true")
})
