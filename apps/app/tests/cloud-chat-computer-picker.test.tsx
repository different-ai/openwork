import { afterAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { CloudChatBinding, CloudChatComputers, CloudChatSelection } from "@openwork/types/den/remote-sessions"
import type { RemoteDevice } from "@openwork/types/den/remote-devices"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const { act } = await import("react")
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})
const { createRoot } = await import("react-dom/client")
const { DenApiError } = await import("../src/app/lib/den")
const { CloudChatComputerMenu, useCloudChatBinding, cloudWorkspaceRevision } = await import("../src/react-app/domains/session/remote-threads/cloud-chat-computer-picker")
const emptyBinding = { computerId: null, revision: null, label: null, folder: null }
const laptop = { id: "laptop", label: "Laptop", folder: "/shared", online: true }
const studio = { id: "studio", label: "Studio", folder: "/shared", online: false }

const sandbox: CloudChatComputers["computers"][number] = { id: "managed", label: "Cloud sandbox", folder: "/shared", online: true, kind: "cloud_sandbox" }

const personal = { ...sandbox, id: `sandbox_${"a".repeat(64)}`, label: "Cloud (Daytona)" }

test("only a current Web workspace with file access enables the selected revision", () => {
  const selection = { computerId: personal.id, revision: "selected", label: "Web", folder: "/shared" }
  const allowed = { ...personal, workspaceFiles: true }
  expect(cloudWorkspaceRevision(selection, "selected", [{ ...allowed, startsWhenNeeded: true }])).toBe("selected")
  for (const computer of [
    personal, { ...allowed, workspaceFiles: false }, { ...allowed, online: false },
    { ...allowed, folder: "/other" }, { ...allowed, id: "sandbox_" + "b".repeat(64) },
  ]) expect(cloudWorkspaceRevision(selection, "selected", [computer])).toBeNull()
  expect(cloudWorkspaceRevision(selection, "selected", undefined)).toBeNull()
  expect(cloudWorkspaceRevision(selection, "old", [allowed])).toBeNull()
  expect(cloudWorkspaceRevision(selection, undefined, [allowed])).toBeNull()
  expect(cloudWorkspaceRevision({ ...selection, folder: "/other" }, "selected", [allowed])).toBeNull()
  for (const id of ["managed", "rdv_device", personal.id + "_ext", personal.id + "_rdv_device"]) {
    expect(cloudWorkspaceRevision({ ...selection, computerId: id }, "selected", [{ ...allowed, id }])).toBeNull()
  }
})

async function mount({ inventoryUnavailable = false, managed = false, daytona = false } = {}) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const cache = new QueryClient()
  const attempts: CloudChatSelection[] = []
  let binding: CloudChatBinding = emptyBinding
  let reachable = true
  const client = {
    async listRemoteDevices() {
      if (inventoryUnavailable) throw new Error("Device inventory unavailable")
      const device: Omit<RemoteDevice, "id" | "label"> = {
        kind: "desktop", source: "desktop_app", provider: "openwork_desktop", disconnectedAt: null,
        access: "mine", lastSeenAt: null, platform: "darwin", availability: "online", state: "ready",
        createdAt: "2026-01-01T00:00:00Z", statusDetail: null, appVersion: null, computerId: null,
        workbotChat: null, workingSince: null, canRename: false, canRemove: false,
        canDisconnect: false, remoteAccess: null,
      }
      return [
        { ...device, id: "unshared", label: "Office Mac" },
        { ...device, id: "unshared", label: "Duplicate Office Mac" },
        { ...device, id: "shared", label: "Shared Mac", access: "shared" },
        { ...device, id: "offline", label: "Offline Mac", availability: "offline" },
        { ...device, id: "vm", label: "Linux VM", kind: "vm", source: "manual", provider: "freestyle", platform: "linux", availability: "paused" },
        { ...device, id: "bot", label: "Workbot VM", kind: "vm", provider: "workbot", source: "workbot" },
        { ...device, id: "laptop", computerId: "laptop-runner", label: "Inventory Laptop", availability: "offline" },
        { ...device, id: "studio", computerId: "studio-runner", label: "Inventory Studio" },
        { ...device, id: "gone", label: "Old Mac", disconnectedAt: "2026-01-01T00:00:00Z" },
      ] satisfies RemoteDevice[]
    },
    async listCloudChatComputers() {
      if (!reachable) throw new Error("Directory unavailable")
      return { computers: managed ? [sandbox, laptop, studio] : daytona ? [personal, laptop, studio] : [laptop, studio] }
    },
    async getCloudChatBinding(org: string, sessionId: string) {
      expect([org, sessionId]).toEqual(["org", "ses_planning"])
      return binding
    },
    async setCloudChatBinding(org: string, sessionId: string, selection: CloudChatSelection) {
      expect([org, sessionId]).toEqual(["org", "ses_planning"])
      attempts.push(selection)
      if (selection.revision !== binding.revision) throw new DenApiError(409, "binding_changed", "Selection changed")
      const label = [sandbox, personal, laptop, studio].find(item => item.id === selection.computerId)?.label ?? null
      binding = { ...selection, revision: "revision-" + attempts.length, label, folder: selection.computerId ? laptop.folder : null }
      return binding
    },
  }
  const target = { client, org: "org", scope: "member", sessionId: "ses_planning" }
  function Menu({ busy, unreachable }: { busy: boolean; unreachable: boolean }) {
    const binding = useCloudChatBinding(target)
    return <CloudChatComputerMenu {...target} binding={binding} busy={busy} unreachable={unreachable} />
  }
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  async function render(busy = false, unreachable = false) {
    await act(async () => root.render(<QueryClientProvider client={cache}>
      <Menu busy={busy} unreachable={unreachable} />
    </QueryClientProvider>))
    await settle()
  }
  await render()
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Choose computer"]')!
  async function click(element: HTMLElement) {
    await act(async () => element.click())
    await settle()
  }
  async function open() {
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
      trigger.click()
    })
    await settle()
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
  }
  const option = (name: string) => {
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(el => el.textContent?.startsWith(name))
    if (!option) throw new Error(`Missing computer option ${name}`)
    return option
  }
  return { host, trigger, attempts, open, click, option, render,
    setBinding(value: CloudChatBinding) { binding = value },
    setReachable(value: boolean) { reachable = value },
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount())
      cache.clear()
      host.remove()
    },
  }
}

test("chooses an online executor and unbinds it with the current revision; offline entries cannot be selected", async () => {
  await using ui = await mount()
  expect(ui.trigger.textContent).toBe("No computer")
  await ui.open()
  expect(ui.option("No computer").getAttribute("aria-checked")).toBe("true")
  const offline = ui.option("Studio")
  expect(offline.getAttribute("aria-disabled")).toBe("true")
  await ui.click(offline)
  expect(ui.attempts).toEqual([])
  await ui.click(ui.option("Laptop"))
  expect(ui.trigger.textContent).toBe("Laptop")
  await ui.open()
  expect(ui.option("Laptop").getAttribute("aria-checked")).toBe("true")
  await ui.click(ui.option("No computer"))
  expect(ui.trigger.textContent).toBe("No computer")
  expect(ui.attempts).toEqual([
    { computerId: "laptop", revision: null },
    { computerId: null, revision: "revision-1" },
  ])
})

test("a chat that never chose shows the Cloud sandbox as its computer with a cloud icon, and No computer can still be chosen on purpose", async () => {
  await using ui = await mount({ managed: true })
  expect(ui.trigger.textContent).toBe("Cloud sandbox")
  expect(ui.trigger.getAttribute("data-computer-selected")).toBe("managed")
  expect(ui.trigger.querySelector("svg")?.getAttribute("class")).toContain("lucide-cloud")
  await ui.open()
  const row = ui.option("Cloud sandbox")
  expect(row.getAttribute("aria-checked")).toBe("true")
  expect(row.getAttribute("aria-disabled")).not.toBe("true")
  expect(row.querySelector("svg.lucide-cloud")).not.toBeNull()
  expect(row.querySelector("svg.lucide-monitor, svg.lucide-laptop")).toBeNull()
  expect(row.textContent).toBe("Cloud sandboxOnline")
  expect(ui.option("No computer").getAttribute("aria-checked")).toBe("false")
  expect(ui.attempts).toEqual([])
  await ui.click(ui.option("No computer"))
  expect(ui.attempts).toEqual([{ computerId: null, revision: null }])
  expect(ui.trigger.textContent).toBe("No computer")
  expect(ui.trigger.getAttribute("data-computer-selected")).toBe("")
  await ui.open()
  expect(ui.option("No computer").getAttribute("aria-checked")).toBe("true")
  expect(ui.option("Cloud sandbox").getAttribute("aria-checked")).toBe("false")
  await ui.click(ui.option("Cloud sandbox"))
  expect(ui.attempts.at(-1)).toEqual({ computerId: "managed", revision: "revision-1" })
  expect(ui.trigger.textContent).toBe("Cloud sandbox")
  await ui.open()
  await ui.click(ui.option("Laptop"))
  expect(ui.trigger.textContent).toBe("Laptop")
  expect(ui.attempts.at(-1)).toEqual({ computerId: "laptop", revision: "revision-2" })
})

test("the member's Daytona workspace is available but never selected implicitly", async () => {
  await using ui = await mount({ daytona: true })
  expect(ui.trigger.textContent).toBe("No computer")
  await ui.open()
  await ui.click(ui.option("Cloud (Daytona)"))
  expect(ui.attempts).toEqual([{ computerId: personal.id, revision: null }])
  expect(ui.trigger.textContent).toBe(personal.label)
})

test("lists known devices without treating inventory as permission to run", async () => {
  await using ui = await mount()
  await ui.open()
  for (const [name, status] of [
    ["Office Mac", "Unavailable"], ["Shared Mac", "Unavailable"], ["Linux VM", "Unavailable"],
    ["Offline Mac", "Offline"], ["Studio", "Offline"],
  ] as const) {
    const option = ui.option(name)
    expect(option.getAttribute("aria-disabled")).toBe("true")
    expect(option.textContent).toContain(status)
    await ui.click(option)
  }
  expect(document.querySelectorAll('[data-computer-id="laptop"]')).toHaveLength(1)
  expect(document.querySelectorAll('[data-computer-id="studio"]')).toHaveLength(1)
  expect(document.querySelectorAll('[data-computer-id="unshared"]')).toHaveLength(1)
  expect(document.querySelector('[data-computer-id="gone"], [data-computer-id="bot"]')).toBeNull()
  expect(ui.option("Laptop").getAttribute("aria-disabled")).not.toBe("true")
  expect(ui.attempts).toEqual([])
  expect(ui.trigger.textContent).toBe("No computer")
})

test("allows a verified computer even when device inventory fails", async () => {
  await using ui = await mount({ inventoryUnavailable: true })
  await ui.open()
  await ui.click(ui.option("Laptop"))
  expect(ui.attempts).toEqual([{ computerId: "laptop", revision: null }])
  expect(ui.trigger.textContent).toBe("Laptop")
})

test("reconciles a revision conflict without overwriting or automatically retrying another client's choice", async () => {
  await using ui = await mount()
  await ui.open()
  ui.setBinding({ computerId: "studio", revision: "another-client", label: "Studio", folder: "/shared" })
  await ui.click(ui.option("Laptop"))
  expect(ui.attempts).toEqual([{ computerId: "laptop", revision: null }])
  expect(ui.host.querySelector('[role="alert"]')?.textContent).toContain("Check the current selection")
  expect(ui.trigger.textContent).toContain("Studio")
  await ui.open()
  await ui.click(ui.option("Laptop"))
  expect(ui.attempts.at(-1)).toEqual({ computerId: "laptop", revision: "another-client" })
  expect(ui.trigger.textContent).toBe("Laptop")
})

test("locks a busy or unreachable chat and offers recovery for a failed directory read", async () => {
  await using ui = await mount()
  await ui.render(true)
  expect(ui.trigger.disabled).toBe(false)
  expect(ui.trigger.dataset.testid).toBe("composer-computer-picker")
  await ui.open()
  expect(document.querySelector('[data-testid="composer-computer-lock"]')?.textContent).toContain("Wait for this turn")
  expect(ui.option("Laptop").getAttribute("aria-disabled")).toBe("true")
  await ui.click(ui.option("Laptop"))
  expect(ui.attempts).toEqual([])
  await ui.render(false, true)
  expect(document.querySelector('[data-testid="composer-computer-lock"]')?.textContent).toContain("reach this chat")
  await ui.click(ui.trigger)
  await ui.render()
  ui.setReachable(false)
  await ui.open()
  expect(document.querySelector('[role="menu"] [role="alert"]')?.textContent).toContain("Couldn’t verify")
  expect(document.querySelector('[role="menuitemradio"]')).toBeNull()
  ui.setReachable(true)
  const refresh = document.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(refresh.textContent).toBe("Refresh computers")
  await ui.click(refresh)
  expect(ui.option("Laptop").getAttribute("aria-disabled")).not.toBe("true")
  expect(ui.attempts).toEqual([])
})
