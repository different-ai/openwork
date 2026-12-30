import { afterAll, expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, type ReactNode } from "react"
import { compose, createPartHost, PublicParts, type ClientApp, type Decisions, type UI } from "@openwork/ui/modules"
import type { AutomationDetail, AutomationRun, AutomationSchedule } from "@openwork/types/automations"
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
const { AutomationListEmptyHeading, AutomationListView, renderAutomationDraftButton } = await import("../src/react-app/domains/automations/automation-list")
const { AutomationOverview } = await import("../src/react-app/domains/automations/automation-overview")
const { AutomationEditor } = await import("../src/react-app/domains/automations/automation-editor")
const { AutomationScheduleFields } = await import("../src/react-app/domains/automations/automation-schedule-fields")
const { AutomationRunDetails } = await import("../src/react-app/domains/automations/automation-run-details")
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous)
  if (ownsDom) await GlobalRegistrator.unregister()
})

const detail: AutomationDetail = {
  automation: {
    id: "private-task", organizationId: "private-org", ownerMemberId: "private-member", name: "Private task",
    currentRevisionId: "private-version", state: "needs_attention", nextDueAt: null, latestRunAt: null,
    needsAttentionReason: { code: "model_access_lost", message: "Private failure", occurredAt: 1 },
    archivedAt: null, createdAt: 1, updatedAt: 1,
  },
  revision: {
    id: "private-version", automationId: "private-task", version: 1, instructions: "Private prompt",
    schedule: { kind: "weekly", timezone: "UTC", hour: 9, minute: 0, daysOfWeek: [1] },
    model: { providerId: "private-provider", modelId: "private-model" }, workspaceId: "private-workspace",
    executionTarget: "desktop", maximumRuntimeMs: 120_000, digest: "private-revision-digest", createdAt: 1,
  },
  latestRun: null,
}
const run: AutomationRun = {
  id: "private-run", automationId: "private-task", revisionId: "private-version", trigger: "manual",
  scheduledFor: null, idempotencyKey: "private-key", status: "running", leaseOwner: null, leaseExpiresAt: null,
  heartbeatAt: null, attemptCount: 1, executionTarget: "desktop", executionThread: null, ...detail.revision.model,
  modelVariant: null, startedAt: 2, finishedAt: null, error: null, resultSummary: "Private result",
  usage: { inputTokens: 12, outputTokens: 4, costMicros: null }, createdAt: 2, updatedAt: 2,
}
type Changes = NonNullable<UI["automations"]>
function plan(automations: Changes, decisions?: Partial<Decisions>) {
  const app: ClientApp = {
    id: "desk", name: "Desk", version: "1",
    sources: [{ id: "reviewed", name: "Reviewed", version: "1", entry: "ui.tsx", digest: "one",
      permissions: [], files: [], features: {}, exports: { automations } }],
  }
  return compose(app, { app, workspaceId: "test", recording: false }, decisions)
}

async function mount(view: ReactNode) {
  const element = document.body.appendChild(document.createElement("div"))
  const root = (await import("react-dom/client")).createRoot(element)
  const host = createPartHost()
  const environment = { host }
  const draw = async (children: ReactNode) => {
    await act(async () => root.render(<PublicParts environment={environment}>{children}</PublicParts>))
  }
  const commit = async (changes: Changes, decisions?: Partial<Decisions>) => {
    const { parts, report } = plan(changes, decisions)
    expect(report.features.some(item => item.error)).toBe(false)
    await act(async () => host.commit(parts))
    const inspection = [...parts.values()].map(part => inspectPresentation(part.node, host))
    expect(JSON.stringify(inspection).toLowerCase()).not.toContain("private")
    return report
  }
  const button = (name: string) => {
    const match = [...element.querySelectorAll("button")].find(item => item.textContent?.trim() === name)
    if (!match) throw new Error("Missing button " + name)
    return match
  }
  const close = async () => {
    await act(async () => root.unmount())
    element.remove()
  }
  await draw(view)
  return { element, host, draw, commit, button, close }
}

test("list layout and row badges restore independently while native navigation and approval stay intact", async () => {
  const open = mock((_id: string) => {})
  const { element, commit, close } = await mount(<AutomationListView items={[detail]} grouped={false} expanded={false}
    pending={[{ automationId: detail.automation.id }]} onExpandedChange={() => {}} onOpen={open} />)
  try {
    const before = element.innerHTML
    const button = element.querySelector("button")
    const observed: object[] = []
    const changes: Changes = { list: {
      columns: { render: ({ slots }) => <header>{slots.name}{slots.lastRun}{slots.nextRun}</header>, lastRun: { label: "Previous" } },
      item: { compact: true, noRuns: { label: "Awaiting first run" },
        after: [{ id: "queue", render: props => { observed.push(props); return props.pendingApproval ? <em>Review</em> : null } }] },
    } }
    const report = await commit(changes)
    expect(element.querySelector("header")?.textContent).toBe("AutomationPreviousNext run")
    expect(element.querySelector("em")?.textContent).toBe("Review")
    expect(observed.at(-1)).toEqual({ state: "needs_attention", lastRun: null, pendingApproval: true, compact: true })
    expect(button?.textContent).toContain("Awaiting first run")
    expect(button?.textContent).toContain("Needs your yes")
    const badge = report.items.find(item => item.target === "automations.list.item")
    if (!badge) throw new Error("Missing list addition")
    await commit(changes, { disabled: [badge.id] })
    expect(element.querySelector("em")).toBeNull()
    expect(element.querySelector("button")).toBe(button)
    expect(button?.className).toContain("py-1.5")
    await act(async () => button?.click())
    expect(open.mock.calls).toEqual([[detail.automation.id]])
    await commit({})
    expect(element.innerHTML).toBe(before)
  } finally { await close() }
})

test("an empty state can own the title and open a draft once, without a scheduling command", async () => {
  const open = mock(() => {})
  const { element, button, commit, close } = await mount(<>
    <AutomationListEmptyHeading reason="initial" title="No Automations yet" />
    {renderAutomationDraftButton("empty", open)}
  </>)
  try {
    await commit({ list: {
      empty: { title: "No tasks", render: ({ reason, title }) => <h3>{reason} {title}</h3> },
      create: { label: "Draft", icon: () => <i />, action: host => { host.invoke(); host.invoke() } },
    } })
    expect(element.querySelector("h3")?.textContent).toBe("initial No tasks")
    expect(button("Draft").querySelector("i")).toBeTruthy()
    await act(async () => button("Draft").click())
    expect(open).toHaveBeenCalledTimes(1)
    await commit({})
    expect(button("New Automation")).toBeTruthy()
  } finally { await close() }
})

test("history additions see status without run details or authority and preserve recovery and busy guards", async () => {
  const command = mock(() => {})
  const retry = mock(() => {})
  const overview = (state: "ready" | "failed" | "empty") => <AutomationOverview detail={detail} model="private-model"
    alerts={<p>Paused until repaired</p>} actions={{ busy: false, run: command, archive: command, back: command, toggle: command, share: null }}
    history={{ runs: state === "ready" ? [run] : [], activeId: null, loading: false, failed: state === "failed", retry, busy: true,
      pending: [{ runId: run.id }], onOpen: command, onClose: command, onCancel: command, approvals: null, receipt: null }} />
  const { element, commit, close, draw, button } = await mount(overview("ready"))
  try {
    const observed: object[] = []
    const runButton = button("Run now")
    const cancel = button("Cancel")
    await commit({ detail: {
      toolbar: { after: [{ id: "hint", render: props => { observed.push(props); return <span>Extra</span> } }] },
      settings: {
        schedule: { render: ({ kind }) => <b>{kind}</b> }, nextRun: { label: "Due" },
        more: { label: "Advanced" }, model: { label: "Inference" },
      },
      history: { heading: { render: ({ count }) => <em>{count} attempts</em> }, empty: { label: "None" },
        retry: { label: "Reload" }, item: { after: [{ id: "progress", render: props => { observed.push(props); return <i>{props.status}</i> } }] } },
    } })
    expect(observed).toContainEqual({ state: "needs_attention", busy: false, editable: false })
    expect(observed).toContainEqual({ status: "running", trigger: "manual", selected: false, pendingApproval: true })
    expect(element.querySelector("dt b")?.textContent).toBe("weekly")
    const settings = button("Advanced")
    await act(async () => settings.click())
    expect(settings.getAttribute("aria-expanded")).toBe("true")
    expect(element.textContent).toContain("Inference")
    expect(element.textContent).toContain("private-model")
    expect(element.querySelector("#automation-history-heading")?.textContent).toBe("1 attempts")
    expect(element.textContent).toContain("Paused until the issue is resolved")
    expect(element.textContent).toContain("Needs your yes")
    expect(button("Run now")).toBe(runButton)
    expect(button("Cancel")).toBe(cancel)
    expect(runButton.disabled).toBe(true)
    expect(cancel.disabled).toBe(true)
    await act(async () => { runButton.click(); cancel.click() })
    expect(command).not.toHaveBeenCalled()
    await draw(overview("failed"))
    expect(element.querySelector("[role=alert]")?.textContent).toContain("Couldn’t load")
    expect(element.textContent).not.toContain("None")
    await act(async () => button("Reload").click())
    expect(retry).toHaveBeenCalledTimes(1)
    await draw(overview("empty"))
    expect(element.textContent).toContain("None")
    await commit({})
    expect(element.textContent).toContain("No runs yet.")
    expect(element.textContent).not.toContain("Extra")
    expect(button("More settings")).toBe(settings)
    expect(settings.getAttribute("aria-expanded")).toBe("true")
    expect(element.textContent).toContain("private-model")
  } finally { await close() }
})

test("schedule and prompt copy changes preserve the editor field, selection and schedule validation", async () => {
  const save = mock(() => {})
  const observed: object[] = []
  const { element, button, commit, close } = await mount(<AutomationEditor initial={{
    name: detail.automation.name, instructions: detail.revision.instructions, schedule: detail.revision.schedule, model: detail.revision.model,
  }} modelOptions={[]} placement="cloud" placementChoices={["cloud"]} cloudOptions={{ accountsOnly: true, cloudComputer: false }}
    busy={false} onSave={save} onCancel={() => {}} submitLabel="Create and activate" />)
  try {
    const field = element.querySelector("textarea")
    if (!field) throw new Error("Missing prompt")
    field.focus()
    field.setSelectionRange(2, 6)
    await commit({ editor: {
      instructions: { label: "Task", placeholder: "What should happen?",
        after: [{ id: "hint", render: props => { observed.push(props); return null } }] },
      schedule: { frequency: { label: "Cadence" }, time: { label: "At" }, days: { label: "Repeat on" }, timezone: { label: "Zone" } },
    } })
    expect(observed.at(-1)).toEqual({ label: "Task", placeholder: "What should happen?" })
    expect(element.querySelector("label[for=automation-time]")?.textContent).toBe("At")
    expect(element.querySelector("label[for=automation-timezone]")?.textContent).toBe("Zone")
    expect(document.activeElement).toBe(field)
    expect(field.selectionStart).toBe(2)
    expect(field.selectionEnd).toBe(6)
    expect(field.required).toBe(true)
    const selectedClass = button("Mon").className
    expect(button("Tue").className).not.toBe(selectedClass)
    await act(async () => button("Mon").click())
    expect(button("Mon").className).toBe(selectedClass)
    await act(async () => button("Tue").click())
    await commit({})
    expect(button("Tue").className).toBe(selectedClass)
    expect(element.querySelector("textarea")).toBe(field)
    expect(field.value).toBe(detail.revision.instructions)
    expect(field.placeholder).toStartWith("Describe the outcome")
    expect(save).not.toHaveBeenCalled()
  } finally { await close() }
})

test("only the current schedule's public fields mount and event triggers have no schedule editor", async () => {
  const change = mock(() => {})
  const editor = (schedule: AutomationSchedule) => <AutomationScheduleFields schedule={schedule} idPrefix="proposal" onChange={change} />
  const { element, host, draw, commit, close } = await mount(editor({
    kind: "interval", timezone: "UTC", everyHours: 2, startHour: 8, endHour: 14, daysOfWeek: [1, 2],
  }))
  try {
    await commit({ editor: { schedule: {
      interval: { start: { label: "Window opens" }, end: { label: "Window closes" } },
      calendar: { moment: { label: "Meeting offset" } }, runAt: { label: "When" },
    } } })
    expect(element.querySelector("label[for=proposal-window-start]")?.textContent).toBe("Window opens")
    expect(element.querySelector("label[for=proposal-window-end]")?.textContent).toBe("Window closes")
    await draw(editor({ kind: "calendar", timezone: "UTC", edge: "end", offsetMinutes: 5, rule: { withExternalAttendees: true } }))
    expect(host.count("automations.editor.schedule.interval.start")).toBe(0)
    expect(element.textContent).toContain("Meeting offset")
    expect(element.textContent).toContain("Only meetings with people outside my organization")
    await draw(editor({ kind: "once", timezone: "UTC", at: 1_800_000_000_000 }))
    expect(element.querySelector("label[for=proposal-once-at]")?.textContent).toBe("When")
    await draw(editor({ kind: "event" }))
    expect(element.innerHTML).toBe("")
    expect(change).not.toHaveBeenCalled()
  } finally { await close() }
})

test("receipt disclosure keeps the host controls, structured payload and connection details out of extension props", async () => {
  const observed: object[] = []
  const { element, commit, close } = await mount(<AutomationRunDetails result='{"private-key":"private-value"}' events={[{
    id: "private-event", runId: run.id, attempt: 1, sequence: 1, type: "capability_execution", createdAt: 2,
    payload: { tool: "read_note", connectionName: "Private destination", outcome: "done" },
  }]} />)
  try {
    const toggle = element.querySelector<HTMLButtonElement>("[data-run-steps-toggle]")
    if (!toggle) throw new Error("Missing disclosure")
    await commit({ detail: { history: { receipt: {
      result: { label: "Output", after: [{ id: "result", render: props => { observed.push(props); return null } }] },
      tools: { label: "Activity", after: [{ id: "tools", render: props => { observed.push(props); return null } }] },
      steps: { label: "Details", after: [{ id: "steps", render: props => props.expanded ? <em>Expanded</em> : null }] },
    } } } })
    expect(observed).toContainEqual({ label: "Output", structured: true })
    expect(observed).toContainEqual({ label: "Activity", count: 1 })
    expect(element.textContent).not.toContain("private-key")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    await act(async () => toggle.click())
    expect(toggle.nextElementSibling?.textContent).toBe("Expanded")
    expect(element.textContent).toContain("private-key")
    await commit({})
    expect(element.querySelector("[data-run-steps-toggle]")).toBe(toggle)
    expect(toggle.textContent).toBe("Hide steps")
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
  } finally { await close() }
})

test("untyped attempts to replace native execution, receipt, editor or scheduling controls fail closed", () => {
  for (const branch of [
    { detail: { toolbar: { render: () => null } } },
    { detail: { history: { item: { action: () => {} } } } },
    { detail: { history: { receipt: { steps: { wrap: () => null } } } } },
    { editor: { instructions: { visible: false } } },
    { editor: { schedule: { frequency: { action: () => {} } } } },
  ]) {
    const changes: Changes = {}
    Object.assign(changes, branch)
    const { report, parts } = plan(changes)
    expect(report.features.some(feature => feature.error)).toBe(true)
    expect(parts.size).toBe(0)
  }
})
