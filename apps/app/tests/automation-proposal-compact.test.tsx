import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { DynamicToolUIPart } from "ai"
import { act } from "react"
import { MemoryRouter, useLocation } from "react-router"
import {
  AUTOMATION_CLOUD_DEFAULT_MODEL,
  type AutomationDetail,
  type AutomationExecutionTargetList,
  type AutomationProposal,
} from "@openwork/types/automations"
import type { DenClient } from "../src/app/lib/den"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const den = { ...await import("../src/app/lib/den") }
const auth = { ...await import("../src/react-app/domains/cloud/den-auth-provider") }
const desktopConfig = { ...await import("../src/react-app/domains/cloud/desktop-config-provider") }
const availability = { ...await import("../src/react-app/domains/automations/automation-availability") }
const sonner = { ...await import("sonner") }

const initialOrg = "org_schedule_card"
let organizationId = initialOrg
const proposal: AutomationProposal = {
  name: "Morning digest",
  instructions: "Summarize unread messages.",
  schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
  executionTarget: "cloud",
}
const part: DynamicToolUIPart = {
  type: "dynamic-tool",
  toolName: "openwork_execute",
  toolCallId: "daily-digest-proposal",
  state: "output-available",
  input: {},
  output: { ok: true, id: "automation.propose", result: { kind: "automation-proposal", created: false, proposal } },
}
const automationId = "automation-morning-digest"
const detail: AutomationDetail = {
  automation: {
    id: automationId, organizationId: initialOrg, ownerMemberId: "fixture-member", name: proposal.name, state: "active",
    currentRevisionId: "fixture-revision", nextDueAt: null, latestRunAt: null, needsAttentionReason: null,
    createdAt: 1, updatedAt: 1, archivedAt: null,
  },
  revision: {
    id: "fixture-revision", automationId, version: 1, instructions: proposal.instructions, schedule: proposal.schedule,
    model: AUTOMATION_CLOUD_DEFAULT_MODEL, executionTarget: "cloud", maximumRuntimeMs: 60_000,
    digest: "fixture-digest-00", createdAt: 1,
  },
  latestRun: null,
}
const targets: AutomationExecutionTargetList = {
  items: [{ kind: "cloud", available: true, runtime: "headless", cloudComputer: false }],
}
const createAutomation = mock<DenClient["createCloudAutomation"]>(async () => detail)
const toastError = mock((_message: string) => {})

mock.module("../src/app/lib/den", () => ({
  ...den,
  readDenSettings: () => ({ ...den.readDenSettings(), activeOrgId: organizationId, authToken: "fixture-token" }),
  createDenClient: (...args: Parameters<typeof den.createDenClient>) => ({
    ...den.createDenClient(...args),
    listAutomationRunners: async () => targets,
    listOrgLlmProviders: async () => [],
    createCloudAutomation: createAutomation,
    getAutomation: async () => detail,
  }),
}))
mock.module("../src/react-app/domains/cloud/den-auth-provider", () => ({ ...auth, useDenAuth: () => ({ isSignedIn: true }) }))
mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({ ...desktopConfig, useDesktopRestriction: () => false }))
mock.module("../src/react-app/domains/automations/automation-availability", () => ({
  ...availability,
  automationCreationPlacement: () => "cloud",
  useAutomationDeploymentEnabled: () => true,
  useDesktopAutomationsEnabled: () => false,
}))
mock.module("sonner", () => ({ ...sonner, toast: Object.assign(() => {}, { success: () => {}, error: toastError }) }))

const { createRoot } = await import("react-dom/client")
const { MessageListProvider } = await import("../src/components/chat/message-list-provider")
const { OpenWorkAutomationProposalTool } = await import("../src/components/tools/openwork-automation-proposal")
const { automationsRoute } = await import("../src/react-app/shell/workspace-routes")
const { AUTOMATION_CHAT_CARDS } = await import("../src/react-app/domains/automations/automation-chat-extension")

const disposers = new Set<() => Promise<void>>()
beforeEach(() => {
  organizationId = initialOrg
  createAutomation.mockReset()
  createAutomation.mockResolvedValue(detail)
  toastError.mockClear()
})
afterEach(async () => {
  for (const dispose of disposers) await dispose()
})
afterAll(async () => {
  mock.module("../src/app/lib/den", () => den)
  mock.module("../src/react-app/domains/cloud/den-auth-provider", () => auth)
  mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => desktopConfig)
  mock.module("../src/react-app/domains/automations/automation-availability", () => availability)
  mock.module("sonner", () => sonner)
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

function CurrentRoute() {
  const { pathname, search } = useLocation()
  return <output data-test-route>{pathname}{search}</output>
}

async function mount(sessionId: string, readOnly = false) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  async function render() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <MessageListProvider
              sessionId={sessionId} workspaceId="fixture-workspace" readOnly={readOnly} automationCards={AUTOMATION_CHAT_CARDS}
              showThinking={false} developerMode={false} displaySuggestions={false} providerConnectedCount={0}
              dispatchAction={() => {}} setPrompt={() => {}} onRevertToUserMessage={() => {}} onEditUserMessage={() => {}}
              onMcpReconnect={async () => { throw new Error("Unexpected reconnect") }} onMcpReopenAuthorization={async () => {}}
            >
              <OpenWorkAutomationProposalTool part={part} />
            </MessageListProvider>
            <CurrentRoute />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })
    await act(async () => { await Bun.sleep(0) })
  }
  async function dispose() {
    disposers.delete(dispose)
    await act(async () => root.unmount())
    client.clear()
    host.remove()
  }
  disposers.add(dispose)
  await render()
  return { host, render, dispose }
}

function findButton(container: ParentNode, text: string) {
  return [...container.querySelectorAll("button")].find((button) => {
    const labelledBy = button.getAttribute("aria-labelledby")
    const label = labelledBy ? document.getElementById(labelledBy) : button
    return label?.textContent?.trim() === text
  })
}

function button(container: ParentNode, text: string) {
  const element = findButton(container, text)
  if (!element) throw new Error(`Missing button: ${text}`)
  return element
}

async function waitFor(expectation: () => void) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      expectation()
      return
    } catch {
      await act(async () => { await Bun.sleep(4) })
    }
  }
  expectation()
}

async function openReview(host: HTMLElement, reviewLabel = "Review and turn on") {
  await act(async () => { button(host, reviewLabel).click() })
  const dialog = document.querySelector("[role=dialog]")
  if (!dialog) throw new Error("Missing review dialog")
  return dialog
}

test("the compact card reviews in a dialog and schedules only once after creation succeeds", async () => {
  const pending = Promise.withResolvers<AutomationDetail>()
  createAutomation.mockReturnValueOnce(pending.promise)
  const { host } = await mount("session-approval")
  expect(host.textContent).toContain("Not on yet")
  expect(findButton(host, "Create and turn on")).toBeUndefined()
  expect(document.querySelector("[role=dialog]")).toBeNull()
  await waitFor(() => expect(host.textContent).toContain(" · Cloud"))

  const dialog = await openReview(host)
  expect(dialog.textContent).toContain(proposal.instructions)
  expect(dialog.textContent).toContain("In the cloud, using only your connected accounts.")
  const approve = button(dialog, "Create and turn on")
  await act(async () => {
    approve.click()
    approve.click()
  })
  expect(createAutomation).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain("Not on yet")
  expect(findButton(host, "Scheduled message")).toBeUndefined()

  await act(async () => { pending.resolve(detail) })
  expect(findButton(host, "Scheduled message")).toBeDefined()
  expect(host.textContent).toContain(" · Cloud")
  expect(document.querySelector("[role=dialog]")).toBeNull()
  await act(async () => { button(host, "Scheduled message").click() })
  expect(host.querySelector("output")?.textContent).toBe(`${automationsRoute()}?automation=${automationId}`)
})

test("a failed creation stays a draft and leaves the review open for retry", async () => {
  createAutomation.mockRejectedValueOnce(new Error("Could not reach the scheduler."))
  const { host } = await mount("session-retry")
  const dialog = await openReview(host)
  const approve = button(dialog, "Create and turn on")
  await waitFor(() => expect(approve.disabled).toBe(false))
  await act(async () => { approve.click() })
  expect(toastError).toHaveBeenCalledWith("Could not reach the scheduler.")
  expect(host.textContent).toContain("Not on yet")
  expect(findButton(host, "Scheduled message")).toBeUndefined()
  expect(document.querySelector("[role=dialog]")).toBe(dialog)
  expect(approve.disabled).toBe(false)
  await act(async () => { approve.click() })
  expect(findButton(host, "Scheduled message")).toBeDefined()
})

test("a remount restores a scheduled proposal only for the same organization and session", async () => {
  const sessionId = "session-restore"
  const first = await mount(sessionId)
  const approve = button(await openReview(first.host), "Create and turn on")
  await waitFor(() => expect(approve.disabled).toBe(false))
  await act(async () => { approve.click() })
  await first.dispose()

  const restored = await mount(sessionId)
  expect(findButton(restored.host, "Scheduled message")).toBeDefined()
  expect(findButton(restored.host, "Review and turn on")).toBeUndefined()
  await waitFor(() => expect(restored.host.textContent).toContain(" · Cloud"))
  expect(createAutomation).toHaveBeenCalledTimes(1)

  const differentSession = await mount("session-other")
  expect(findButton(differentSession.host, "Review and turn on")).toBeDefined()
  await differentSession.dispose()
  organizationId = "org_other_schedule_card"
  await restored.render()
  expect(findButton(restored.host, "Review and turn on")).toBeDefined()
  expect(findButton(restored.host, "Scheduled message")).toBeUndefined()
})

test("a read-only transcript can review a draft but cannot turn it on", async () => {
  const { host } = await mount("session-read-only", true)
  expect(host.textContent).toContain("Can't turn on yet")
  expect(findButton(host, "Review and turn on")).toBeUndefined()
  const dialog = await openReview(host, "Review schedule")
  expect(dialog.textContent).toContain("Read-only")
  const approve = button(dialog, "Create and turn on")
  expect(approve.disabled).toBe(true)
  await act(async () => { approve.click() })
  expect(createAutomation).not.toHaveBeenCalled()
})
