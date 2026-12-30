import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, isValidElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { compose, createPartHost, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules"
import type { AutomationDetail, AutomationRun, AutomationSharing } from "@openwork/types/automations"
import type { AutomationsDenContext } from "../src/react-app/domains/automations/use-automations"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const { createRoot } = await import("react-dom/client")
const { MemoryRouter } = await import("react-router")
const { createDenClient } = await import("../src/app/lib/den")
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context")
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
const { inspectPresentation } = await import("../src/react-app/kernel/modules/presentation")
const queries = await import("../src/react-app/domains/automations/use-automations")
const setup = await import("../src/react-app/domains/automations/use-automation-editor-setup")
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider")
const { AutomationOverview } = await import("../src/react-app/domains/automations/automation-overview")
const { AutomationListView } = await import("../src/react-app/domains/automations/automation-list")
const { AutomationShareButton } = await import("../src/react-app/domains/automations/automation-share-button")
const { SharedAutomationsSection } = await import("../src/react-app/domains/automations/shared-automations-section")
const { AutomationReceiptCard } = await import("../src/react-app/domains/automations/automation-receipt-card")
const { AutomationsPage } = await import("../src/react-app/domains/automations/automations-page")

const organizationId = "private-org"
const principalId = "private-principal"
const task = {
  id: "private-task", organizationId, ownerMemberId: "private-owner", name: "Private task",
  currentRevisionId: "private-version", state: "active", nextDueAt: null, latestRunAt: null,
  needsAttentionReason: null, archivedAt: null, createdAt: 1, updatedAt: 1,
} satisfies AutomationDetail["automation"]
const detail: AutomationDetail = {
  automation: task, latestRun: null,
  revision: {
    id: task.currentRevisionId, automationId: task.id, version: 1, instructions: "Private directions ".repeat(30) + "secret ending",
    schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
    model: { providerId: "private-provider", modelId: "private-model" }, workspaceId: "private-workspace",
    executionTarget: "desktop", maximumRuntimeMs: 120_000, digest: "private-digest", createdAt: 1,
  },
}
const run: AutomationRun = {
  id: "private-run", automationId: task.id, revisionId: task.currentRevisionId, trigger: "manual",
  scheduledFor: null, idempotencyKey: "private-key", status: "running", leaseOwner: null, leaseExpiresAt: null,
  heartbeatAt: null, attemptCount: 1, executionTarget: "desktop", executionThread: null, ...detail.revision.model,
  modelVariant: null, startedAt: 2, finishedAt: null, error: null, resultSummary: "Private result",
  usage: { inputTokens: 12, outputTokens: 4, costMicros: null }, createdAt: 2, updatedAt: 2,
}

type Changes = NonNullable<UI["automations"]>
function plan(automations: Changes) {
  const app: ClientApp = {
    id: "office", name: "Office", version: "1",
    sources: [{ id: "reviewed", name: "Reviewed", version: "1", entry: "ui.tsx", digest: "one",
      permissions: [], files: [], features: {}, exports: { automations } }],
  }
  return compose(app, { app, workspaceId: "workspace", recording: false })
}

function harness() {
  const element = document.body.appendChild(document.createElement("div"))
  const root = createRoot(element)
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } })
  const client = createDenClient({ baseUrl: "https://private.invalid", token: "private-token" })
  const context: AutomationsDenContext = { client, organizationId, ready: true, queryRoot: ["den", "automations", organizationId] }
  const seed = (key: unknown[], data: unknown) => cache.setQueryData([...context.queryRoot, ...key], data)
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
  let leases = 0
  const host = createPartHost(undefined, undefined, () => { leases++; return () => { leases-- } })
  const environment = { host }
  const auth = { user: null, verifiedIdentity: { principalId, organizationId }, error: null, refresh: async () => {} }
  const draw = async (children: ReactNode) => {
    await act(async () => root.render(
      <PublicParts environment={environment}>
        <QueryClientProvider client={cache}>
          <DenAuthContext.Provider value={{ ...auth, status: "signed_in", isSignedIn: true }}>
            {children}
          </DenAuthContext.Provider>
        </QueryClientProvider>
      </PublicParts>,
    ))
  }
  const apply = async (changes: Changes) => {
    const { report, parts } = plan(changes)
    expect(report.features.some(item => item.error)).toBe(false)
    await act(async () => host.commit(parts))
    const inspection = [...parts.values()].map(part => inspectPresentation(part.node, host))
    expect(JSON.stringify(inspection).toLowerCase()).not.toContain("private")
  }
  const close = async () => {
    await act(async () => root.unmount())
    cache.clear()
    element.remove()
    expect(leases).toBe(0)
    expect(network).not.toHaveBeenCalled()
  }
  return { element, host, draw, apply, seed, client, context, close, held: () => leases > 0 }
}
let view: ReturnType<typeof harness>
beforeEach(() => { view = harness() })
afterEach(async () => {
  try { await view.close() }
  finally { mock.restore() }
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous)
  if (ownsDom) await GlobalRegistrator.unregister()
})
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const match = document.querySelector<T>(selector)
  if (!match) throw new Error("Missing " + selector)
  return match
}
function button(name: string) {
  const match = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === name)
  if (!match) throw new Error("Missing button " + name)
  return match
}
async function click(control: HTMLElement) {
  await act(async () => control.click())
}

test("native instructions, settings, navigation, busy guards and approval state survive selective ownership and restore", async () => {
  const seen: object[] = []
  const edit = mock(() => {})
  const execute = mock(() => {})
  const cancel = mock((_id: string) => {})
  const open = mock((_run: AutomationRun) => {})
  const actions = { back: () => {}, edit, archive: () => {}, toggle: () => {}, run: execute, share: null }
  const show = (busy: boolean, activeId: string | null = null) => view.draw(
    <AutomationOverview detail={detail} model="Private model" alerts={null} actions={{ ...actions, busy }}
      history={{ runs: [run], busy, activeId, loading: false, failed: false, retry: () => {}, onOpen: open,
        onClose: () => {}, onCancel: cancel, pending: [{ runId: run.id }], approvals: <p>Native approvals</p>, receipt: <p>Private receipt</p> }} />,
  )
  await show(true)
  const toggle = button("Show full instructions")
  const row = get<HTMLButtonElement>("[data-automation-history-row] button")
  const stale: Array<() => void> = []
  const observe = (props: object) => { seen.push(props); return null }
  await view.apply({ detail: {
    heading: { after: [{ id: "state", render: observe }] },
    toolbar: {
      edit: { label: "Edit task", action: ({ invoke }) => { invoke(); invoke() },
        render: ({ invoke, label }) => { stale.push(invoke); return <button onClick={invoke}>{label}</button> } },
      run: { after: [{ id: "guard", render: observe }] },
    },
    instructions: { after: [{ id: "footer", render: observe }], toggle: { label: "Show details" } },
    settings: { target: { label: "Computer" }, value: { after: [{ id: "note", render: props => {
      seen.push(props)
      return props.field === "model" ? <em>Use a permitted model</em> : null
    } }] } },
    history: { item: {
      open: { before: [{ id: "status", render: observe }] },
      cancel: { after: [{ id: "busy", render: observe }] },
      usage: { after: [{ id: "usage", render: observe }] },
    } },
  } })
  expect(button("Show details")).toBe(toggle)
  expect(button("Run now").disabled).toBe(true)
  expect(button("Cancel").disabled).toBe(true)
  expect(view.element.textContent).toContain("Native approvals")
  expect(row.textContent).toContain("Needs your yes")
  expect(seen).toContainEqual({ selected: false, status: "running" })
  expect(seen).toContainEqual({ disabled: true })
  expect(view.element.textContent).not.toContain("secret ending")
  await click(button("Edit task"))
  expect(edit).toHaveBeenCalledTimes(1)
  await click(button("Run now"))
  await click(button("Cancel"))
  expect(execute).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
  await click(toggle)
  expect(view.element.textContent).toContain("secret ending")
  await click(button("More settings"))
  expect(view.element.textContent).toContain("Use a permitted model")
  expect(seen).toContainEqual({ field: "target" })
  await click(row)
  expect(open.mock.calls).toEqual([[run]])
  await show(false, run.id)
  expect(view.element.textContent).toContain("Private receipt")
  expect(seen).toContainEqual({ selected: true, status: "running" })
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await click(button("Cancel"))
  expect(cancel.mock.calls).toEqual([[run.id]])
  await view.apply({})
  expect(button("Show less")).toBe(toggle)
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  expect(view.element.textContent).not.toContain("Use a permitted model")
  expect(get("[data-automation-history-row] button")).toBe(row)
  await act(async () => { for (const invoke of stale) invoke() })
  expect(edit).toHaveBeenCalledTimes(1)
  await click(button("Run now"))
  expect(execute).toHaveBeenCalledTimes(1)
})

test("desktop group disclosure keeps the native pending warning, state and click target", async () => {
  const expand = mock((_expanded: boolean) => {})
  const show = (expanded: boolean) => view.draw(<AutomationListView items={[detail]} grouped expanded={expanded}
    pending={[{ automationId: task.id }]} onExpandedChange={expand} onOpen={() => {}} />)
  await show(false)
  const trigger = get<HTMLButtonElement>("[data-desktop-automations] button")
  await view.apply({ list: { desktop: { label: "On device", after: [{ id: "row", render: ({ expanded, pendingApproval, count }) =>
    <em>{pendingApproval && expanded ? "Check" : "Group"} {count}</em> }] } } })
  expect(trigger.textContent).toContain("On device")
  expect(trigger.textContent).toContain("Needs your yes")
  await click(trigger)
  expect(expand).toHaveBeenCalledTimes(1)
  expect(expand.mock.calls[0]?.[0]).toBe(true)
  await show(true)
  expect(get("em").textContent).toBe("Check 1")
  await view.apply({})
  expect(trigger.textContent).toContain("Desktop automations")
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(get("[data-desktop-automations] button")).toBe(trigger)
})

function sharingCache(canShareOrgWide: boolean) {
  view.seed(["sharing-context", principalId], {
    canShareOrgWide,
    directory: {
      currentMemberId: task.ownerMemberId,
      members: [{ id: "private-person", name: "Private person" }],
      teams: [],
    },
  })
  view.seed(["sharing", task.id, principalId], { orgWide: false, memberIds: ["private-person"], teamIds: [] })
}

test("sharing additions mount only for the owner, preserve the permission check and never receive the directory", async () => {
  sharingCache(false)
  const save = spyOn(view.client, "updateAutomationSharing").mockRejectedValue(new Error("Unexpected save"))
  const seen: object[] = []
  const show = (ownerMemberId: string) => view.draw(<AutomationShareButton context={view.context}
    automation={{ ...task, ownerMemberId }} refresh={async () => {}} />)
  await show("private-other")
  await view.apply({ detail: { sharing: {
    after: [{ id: "share", render: props => { seen.push(props); return <i>{props.open ? "Editing" : "Owner"}</i> } }],
    dialog: { after: [{ id: "dialog", render: props => { seen.push(props); return <em>Help</em> } }] },
  } } })
  expect(view.host.count("automations.detail.sharing")).toBe(0)
  expect(seen).toHaveLength(0)
  await show(task.ownerMemberId)
  expect(get("i").textContent).toBe("Owner")
  await click(button("Shared"))
  expect(view.held()).toBe(true)
  const dialog = get('[role="dialog"]')
  const everyone = get<HTMLInputElement>("#automation-sharing-everyone")
  expect(everyone.disabled).toBe(true)
  expect(button("Save changes").disabled).toBe(true)
  expect(dialog.textContent).toContain("Private person")
  expect(dialog.textContent).toContain("Help")
  expect(seen).toContainEqual({ busy: false })
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await click(everyone)
  expect(everyone.checked).toBe(false)
  expect(button("Save changes").disabled).toBe(true)
  await click(get('[aria-label="Remove Private person"]'))
  expect(button("Save changes").disabled).toBe(false)
  await view.apply({})
  expect(get('[role="dialog"]') === dialog).toBe(true)
  expect(dialog.textContent).not.toContain("Help")
  expect(dialog.textContent).not.toContain("Private person")
  expect(button("Save changes").disabled).toBe(false)
  await click(button("Cancel"))
  expect(view.held()).toBe(false)
  expect(save).not.toHaveBeenCalled()
})

test("sharing is sent only by a native save and stays busy until the original update completes", async () => {
  sharingCache(true)
  const pending = Promise.withResolvers<AutomationSharing>()
  const save = spyOn(view.client, "updateAutomationSharing").mockReturnValue(pending.promise)
  const refresh = mock(async () => {})
  await view.draw(<AutomationShareButton context={view.context} automation={task} refresh={refresh} />)
  await view.apply({ detail: { sharing: { dialog: { after: [{ id: "sync", render: ({ busy }) =>
    <em>{busy ? "Pending" : "Ready"}</em> }] } } } })
  await click(button("Shared"))
  await click(get("#automation-sharing-everyone"))
  expect(save).not.toHaveBeenCalled()
  await click(button("Save changes"))
  const input = { orgWide: true, memberIds: ["private-person"], teamIds: [] }
  expect(save.mock.calls).toEqual([[organizationId, task.id, input]])
  expect(get("em").textContent).toBe("Pending")
  expect(button("Cancel").disabled).toBe(true)
  expect(button("Save changes").disabled).toBe(true)
  await click(button("Close"))
  expect(view.held()).toBe(true)
  await view.apply({})
  expect(button("Save changes").disabled).toBe(true)
  await act(async () => pending.resolve(input))
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledTimes(1)
  expect(view.held()).toBe(false)
})

test("shared copies keep their IDs host-side and lock all rows until refresh, including failure recovery", async () => {
  view.seed(["shared", principalId], { items: ["private-first", "private-second"].map(id => ({
    id, name: "Private automation", executionTarget: "cloud", schedule: detail.revision.schedule,
    sharedBy: { name: "Private colleague" }, action: { kind: "agent", instructions: "Private workflow" },
  })) })
  const pending = Promise.withResolvers<AutomationDetail>()
  const copy = spyOn(view.client, "copySharedAutomation").mockReturnValueOnce(pending.promise).mockResolvedValue(detail)
  const open = mock((_id: string) => {})
  const refresh = mock(async () => {})
  const seen: object[] = []
  const show = (search: string) => view.draw(<SharedAutomationsSection context={view.context} search={search} refresh={refresh} openAutomation={open} />)
  await show("")
  await view.apply({ list: { shared: { item: {
    before: [{ id: "row", render: props => { seen.push(props); return null } }],
    copy: { after: [{ id: "copy", render: props => {
      seen.push(props)
      return props.pending ? <em>Copying</em> : null
    } }] },
    error: { after: [{ id: "failed", render: props => { seen.push(props); return <em>Recheck access</em> } }] },
  } } } })
  const buttons = [...view.element.querySelectorAll("button")]
  expect(buttons).toHaveLength(2)
  await click(buttons[0])
  expect(buttons.every(item => item.disabled)).toBe(true)
  expect(get("em").textContent).toBe("Copying")
  expect(view.held()).toBe(true)
  await click(buttons[1])
  expect(copy.mock.calls).toEqual([[organizationId, "private-first"]])
  await act(async () => pending.reject({ code: "automation_not_found" }))
  expect(get("em").textContent).toBe("Recheck access")
  expect(view.element.textContent).toContain("no longer shared")
  expect(view.held()).toBe(false)
  expect(open).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
  expect(seen).toContainEqual({ target: "cloud" })
  expect(seen).toContainEqual({ disabled: true, pending: false })
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await view.apply({})
  expect(buttons.every(item => !item.disabled)).toBe(true)
  await click(buttons[1])
  expect(copy.mock.calls[1]).toEqual([organizationId, "private-second"])
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(open.mock.calls).toEqual([[task.id]])
  await show("private search with no match")
  expect(view.host.count("automations.list.shared.item")).toBe(0)
})

test("the reconnect fallback uses only the host URL and restores without remounting the button", async () => {
  const open = mock((_url: string) => {})
  const fix = { label: "Reconnect private tool", url: "https://private.invalid/private-connection" }
  await view.draw(<AutomationReceiptCard receipt={{ automation: task, revision: detail.revision, run, events: [] }}
    connectionFix={fix} openLink={open} />)
  const reconnect = button(fix.label)
  const seen: object[] = []
  await view.apply({ detail: { history: { receipt: { reconnect: {
    after: [{ id: "note", render: props => { seen.push(props); return <em>Access required</em> } }],
  } } } } })
  expect(seen).toEqual([{}])
  expect(get("em").textContent).toBe("Access required")
  expect(open).not.toHaveBeenCalled()
  await click(reconnect)
  expect(open.mock.calls).toEqual([[fix.url]])
  await view.apply({})
  expect(button(fix.label) === reconnect).toBe(true)
})

function pageContext(data: AutomationDetail) {
  const { context, client, seed } = view
  spyOn(queries, "useAutomationsDenContext").mockReturnValue(context)
  spyOn(setup, "useAutomationEditorSetup").mockImplementation(() => ({
    targetsQuery: useQuery({ queryKey: ["runners"], queryFn: () => client.listAutomationRunners(organizationId), enabled: false }),
    placementChoices: ["cloud", "desktop"], cloudRunAvailable: true, cloudOptions: undefined,
    connectedAccounts: [], modelsByPlacement: { desktop: [], cloud: [] },
    modelsByPlacementFor: () => ({ desktop: [], cloud: [] }), modelsFor: () => [],
  }))
  seed(["list"], { items: [data] })
  seed(["detail", task.id], data)
  seed(["runs", task.id], { items: [run] })
  seed(["runner-presence"], { connected: false })
  seed(["shared", principalId], { items: [] })
  sharingCache(false)
}

function page(search: string, grouped: boolean) {
  return view.draw(<PlatformProvider value={createDefaultPlatform()}>
    <MemoryRouter initialEntries={["/automations?" + search]}>
      <AutomationsPage groupDesktop={grouped} approvals={{
        pending: [{ automationId: task.id, runId: run.id, toolName: "Private tool", connectionName: "Private connection" }],
        renderForRun: () => <p>Native approvals</p>, renderStatus: () => null,
      }} />
    </MemoryRouter>
  </PlatformProvider>)
}

test("the classic page keeps a real archive confirmation across restore and sends only a confirmed request", async () => {
  pageContext(detail)
  const archive = spyOn(view.client, "archiveAutomation").mockRejectedValue(new Error("Fixture refusal"))
  const runNow = spyOn(view.client, "runAutomationNow").mockRejectedValue(new Error("Unexpected run"))
  const seen: object[] = []
  await page("automation=" + task.id, false)
  const trigger = get<HTMLButtonElement>('[aria-label="Archive Automation"]')
  expect(view.element.textContent).toContain("No desktop connected")
  await view.apply({ detail: {
    back: { iconOnly: { title: "Return to list" } },
    toolbar: { archive: { after: [{ id: "archive", render: props => { seen.push(props); return <em>Requires confirmation</em> } }] } },
    settings: { nextRun: { caption: { label: "Next start" } } },
    instructions: { heading: { label: "Brief" } },
    history: { receipt: { heading: { label: "Run detail" } } },
    offline: { after: [{ id: "offline", render: props => { seen.push(props); return null } }] },
  } })
  expect(get('[aria-label="Return to list"]')).toBeDefined()
  expect(view.element.textContent).toContain("Requires confirmation")
  expect(view.element.textContent).toContain("Next start")
  expect(view.element.textContent).toContain("Run detail")
  expect(view.element.textContent).toContain("Brief")
  expect(view.element.textContent).toContain("Private directions")
  expect(view.element.textContent).toContain("Native approvals")
  expect(view.element.textContent).toContain("Needs your yes")
  expect(seen).toContainEqual({ disabled: false })
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await click(trigger)
  const dialog = get('[role="alertdialog"]')
  expect(dialog.textContent).toContain("Future runs will stop")
  expect(view.held()).toBe(true)
  expect(archive).not.toHaveBeenCalled()
  await view.apply({})
  expect(get('[role="alertdialog"]') === dialog).toBe(true)
  const cancel = dialog.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')
  if (!cancel) throw new Error("Missing native cancel")
  await click(cancel)
  expect(view.held()).toBe(false)
  expect(archive).not.toHaveBeenCalled()
  await click(trigger)
  await click(button("Archive"))
  expect(archive.mock.calls).toEqual([[organizationId, task.id]])
  expect(runNow).not.toHaveBeenCalled()
})

test("grouped history refuses mismatched threads and preserves the model block in native options", async () => {
  const data: AutomationDetail = { ...detail, automation: { ...task, state: "needs_attention",
    needsAttentionReason: { code: "model_access_lost", message: "Private warning", occurredAt: 3 } } }
  pageContext(data)
  view.seed(["receipt", run.id], { ...data, run, events: [] })
  const runNow = spyOn(view.client, "runAutomationNow").mockRejectedValue(new Error("Unexpected run"))
  const seen: object[] = []
  const observe = (props: object) => { seen.push(props); return null }
  await page("automation=" + task.id + "&run=" + run.id + "&thread=private-other-thread", true)
  await view.apply({ detail: {
    attention: { after: [{ id: "model", render: observe }], repair: { label: "Review model" } },
    toolbar: { more: { title: "Task options" }, runInCloud: { after: [{ id: "cloud", render: observe }] } },
    history: { receipt: { error: { after: [{ id: "issue", render: observe }] } } },
  } })
  expect(view.element.textContent).toContain("no longer matches the selected run")
  expect(view.element.textContent).not.toContain("Private result")
  expect(button("Review model")).toBeDefined()
  expect(button("Run now").disabled).toBe(true)
  await click(button("Run now"))
  await click(get('[aria-label="Task options"]'))
  const cloud = get("[data-automation-run-in-cloud]")
  expect(cloud.getAttribute("aria-disabled")).toBe("true")
  await click(cloud)
  expect(runNow).not.toHaveBeenCalled()
  expect(seen).toContainEqual({ model: true, editable: true })
  expect(seen).toContainEqual({ reason: "mismatch" })
  expect(seen).toContainEqual({ disabled: true })
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await view.apply({})
  expect(button("Select a supported model")).toBeDefined()
  expect(button("Run now").disabled).toBe(true)
})

test("untyped attempts to take over execution, disclosure of private content, sharing or confirmation fail closed", () => {
  for (const branch of [
    { detail: { toolbar: { run: { action: () => {} } } } },
    { detail: { toolbar: { runInCloud: { visible: false } } } },
    { detail: { toolbar: { archive: { render: () => null } } } },
    { detail: { toolbar: { schedule: { action: () => {} } } } },
    { detail: { toolbar: { restore: { action: () => {} } } } },
    { detail: { instructions: { wrap: () => null } } },
    { detail: { settings: { value: { render: () => null } } } },
    { detail: { sharing: { action: () => {} } } },
    { detail: { sharing: { dialog: { render: () => null } } } },
    { list: { shared: { item: { copy: { action: () => {} } } } } },
    { detail: { history: { item: { cancel: { action: () => {} } } } } },
    { detail: { history: { receipt: { openLocal: { action: () => {} } } } } },
    { detail: { history: { receipt: { reconnect: { wrap: () => null } } } } },
  ]) {
    const changes: Changes = {}
    Object.assign(changes, branch)
    const { report, parts } = plan(changes)
    expect(report.features.some(item => item.error)).toBe(true)
    expect(parts.size).toBe(0)
  }
})

test("search and empty-list contributions update from a boolean and never receive the search term", async () => {
  pageContext(detail)
  view.seed(["list"], { items: [] })
  const seen: object[] = []
  await page("", true)
  const search = get<HTMLInputElement>('input[aria-label="Search Automations"]')
  const original = view.element.textContent
  await view.apply({ list: { empty: { description: { render: ({ native, ...props }) => {
    seen.push({ ...props, native: isValidElement(native) ? native.props : native })
    return <em>{props.searching ? "Try another phrase" : "Set up a schedule"}</em>
  } } } } })
  expect(get("em").textContent).toBe("Set up a schedule")
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "private query")
    search.dispatchEvent(new Event("input", { bubbles: true }))
  })
  expect(get("em").textContent).toBe("Try another phrase")
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await view.apply({})
  expect(search.value).toBe("private query")
  expect(view.element.textContent).toContain("Try a different search.")
  expect(view.element.textContent).not.toBe(original)
})

test("a workflow without scheduling permission retains its warning and cannot be started by an editor addition", async () => {
  pageContext(detail)
  spyOn(desktopConfig, "useCheckDesktopRestriction").mockReturnValue(() => false)
  view.seed(["workflow", "private-workflow"], { canSchedule: false, title: "Private workflow" })
  const create = spyOn(view.client, "createCloudAutomation").mockRejectedValue(new Error("Unexpected create"))
  const seen: object[] = []
  const observe = (props: object) => { seen.push(props); return null }
  await page("create=1&workflow=private-workflow", true)
  await view.apply({ editor: {
    back: { title: "Leave setup" },
    placement: { after: [{ id: "where", render: observe }] },
    workflow: { after: [{ id: "workflow", render: observe }] },
  } })
  expect(view.held()).toBe(true)
  expect(seen).toContainEqual({ blocked: true })
  expect(seen).toContainEqual({ target: "cloud", multiple: false })
  expect(view.element.textContent).toContain("but not schedule it")
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private")
  await click(get('[aria-label="Leave setup"]'))
  expect(view.held()).toBe(false)
  expect(view.host.count("automations.editor.workflow")).toBe(0)
  expect(create).not.toHaveBeenCalled()
})

test("archived actions stay distinct from normal execution and a missing receipt can be closed safely", async () => {
  const restore = mock(() => {})
  const close = mock(() => {})
  const execute = mock(() => {})
  const stale: Array<() => void> = []
  const show = (busy: boolean, activeId: string | null) => view.draw(
    <AutomationOverview detail={{ ...detail, automation: { ...task, state: "archived" } }} model="Private model" alerts={null}
      actions={{ busy, restore, run: execute, back: () => {}, archive: () => {}, toggle: () => {}, share: null }}
      history={{ runs: [], busy, activeId, loading: false, failed: false, retry: () => {}, onOpen: () => {},
        onClose: close, onCancel: () => {}, approvals: null, receipt: <p>Private receipt</p> }} />,
  )
  await show(true, run.id)
  await view.apply({ detail: {
    toolbar: { restore: { after: [{ id: "restore", render: ({ disabled }) => disabled ? <em>Busy</em> : null }] } },
    history: { close: { label: "Hide details", after: [{ id: "close", render: ({ invoke }) => { stale.push(invoke); return null } }] } },
  } })
  expect(get("em").textContent).toBe("Busy")
  expect(view.host.count("automations.detail.toolbar.run")).toBe(0)
  await click(button("Restore"))
  expect(restore).not.toHaveBeenCalled()
  await click(button("Hide details"))
  expect(close).toHaveBeenCalledTimes(1)
  await show(false, null)
  await act(async () => { for (const invoke of stale) invoke() })
  expect(close).toHaveBeenCalledTimes(1)
  expect(view.element.textContent).not.toContain("Private receipt")
  await click(button("Restore"))
  expect(restore).toHaveBeenCalledTimes(1)
  expect(execute).not.toHaveBeenCalled()
})
