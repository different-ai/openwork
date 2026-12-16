/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, useLayoutEffect } from "react"
import type { Root } from "react-dom/client"
import type { UIMessage } from "ai"
import type { RemoteSessionThreadStatus } from "@openwork/types/automations"
import type { RemoteThreadEntry } from "../src/react-app/domains/session/remote-threads/remote-thread-store"

type TrackerModule = typeof import("../src/react-app/domains/session/surface/composer/composer-subagent-tracker")
type StoreModule = typeof import("../src/react-app/domains/session/status/session-activity-store")

let createRoot: typeof import("react-dom/client")["createRoot"]
let tracker: TrackerModule
let store: StoreModule["useSessionActivityStore"]
let remoteStore: typeof import("../src/react-app/domains/session/remote-threads/remote-thread-store")["useRemoteThreadStore"]
const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
beforeAll(async () => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  createRoot = (await import("react-dom/client")).createRoot
  tracker = await import("../src/react-app/domains/session/surface/composer/composer-subagent-tracker")
  store = (await import("../src/react-app/domains/session/status/session-activity-store")).useSessionActivityStore
  remoteStore = (await import("../src/react-app/domains/session/remote-threads/remote-thread-store")).useRemoteThreadStore
})
afterAll(async () => { if (ownedDom) await GlobalRegistrator.unregister() })
let root: Root | null = null
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  remoteStore.setState({ threads: {} })
  document.body.innerHTML = ""
})

const WORKSPACE = "ws_tracker"

type AgentState = "working" | "done" | "error" | "stopped"

function taskPart(id: string, agent: string, description: string, state: AgentState, childSessionId: string): UIMessage["parts"][number] {
  const base = {
    type: "dynamic-tool" as const,
    toolName: "task",
    toolCallId: id,
    input: { description, prompt: description, subagent_type: agent },
    callProviderMetadata: { openwork: { childSessionId } },
  }
  if (state === "done") return { ...base, state: "output-available", output: "Finished." }
  if (state === "error") return { ...base, state: "output-error", errorText: "Task failed: 3 tests did not pass." }
  if (state === "stopped") return { ...base, state: "output-error", errorText: "The operation was aborted." }
  return { ...base, state: "input-available" }
}

function turn(parts: UIMessage["parts"], earlier: UIMessage["parts"] = []): UIMessage[] {
  return [
    { id: "u0", role: "user", parts: [{ type: "text", text: "Earlier request" }] },
    { id: "a0", role: "assistant", parts: earlier },
    { id: "u1", role: "user", parts: [{ type: "text", text: "Get the billing release ready." }] },
    { id: "a1", role: "assistant", parts },
  ]
}

async function render(messages: UIMessage[], options: {
  parentActive?: boolean
  onOpen?: (id: string) => void
  onStop?: (id: string) => void
  remote?: Parameters<TrackerModule["ComposerSubagentTracker"]>[0]["remote"]
} = {}) {
  const container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <tracker.ComposerSubagentTracker
        messages={messages}
        workspaceId={WORKSPACE}
        parentActive={options.parentActive ?? true}
        syncDegraded={false}
        onOpenSubagentSession={options.onOpen}
        onStopSubagentSession={options.onStop}
        remote={options.remote}
      />,
    )
  })
  return container
}

const rowKinds = (container: HTMLElement) => [...container.querySelectorAll("[data-subagent-tracker-row]")]
  .map((row) => row.getAttribute("data-subagent-tracker-kind"))

const owner = { workspaceId: WORKSPACE, sessionId: "parent" }

function remoteEntry(id: string, state: RemoteSessionThreadStatus["state"], overrides?: Partial<RemoteSessionThreadStatus>): RemoteThreadEntry {
  const now = Date.now()
  const title = "Prepare the release checklist from the current documentation"
  const start: RemoteThreadEntry["start"] = {
    key: `command:${id}`, ref: { commandId: id }, toolCallId: `call_${id}`, title, prompt: title,
    target: "desktop", sessionId: state === "starting" ? null : id, workspaceId: "remote_ws", computerId: "computer",
  }
  return {
    start, organizationId: "org_test", version: "v1", stale: false, checkedAt: now,
    activeSince: now - 65_000, firstSeenAt: now - 65_000, followedUpAt: null,
    owners: { [`${WORKSPACE}:${owner.sessionId}`]: owner }, viewers: 0, lastViewedAt: now,
    status: {
      ref: id, changed: true, version: "v1", target: "desktop", state, waitingFor: null, title,
      computerId: "computer", computerLabel: "Office Mac Studio with a long device name", sessionId: start.sessionId,
      workspaceId: start.workspaceId, messageCount: 0, preview: null, latestStep: null, error: null, observedAt: now,
      ...overrides,
    },
  }
}

test("remote and local tasks share one tracker; remote state, elapsed, and actions use the same row anatomy", async () => {
  const entries = [
    remoteEntry("starting", "starting"),
    remoteEntry("running", "running"),
    remoteEntry("permission", "waiting", { waitingFor: "permission" }),
    remoteEntry("question", "waiting", { waitingFor: "question" }),
    remoteEntry("done", "idle"),
    remoteEntry("failed", "error", { error: { code: "failed", message: "Task failed" } }),
    remoteEntry("stopped", "error", { error: { code: "aborted", message: "Task aborted" } }),
    { ...remoteEntry("stale", "running"), stale: true },
  ]
  remoteStore.setState({ threads: Object.fromEntries(entries.map((entry) => [entry.start.key, entry])) })
  const opened: string[] = []
  const container = await render(turn([taskPart("local", "general", "Review the draft", "working", "ses_local")]), {
    remote: { owner, tasks: entries.map((entry) => ({ start: entry.start, startedAt: entry.activeSince })), onOpen: (start) => opened.push(start.key) },
  })
  const rows = [...container.querySelectorAll("[data-subagent-tracker-remote]")]
  const words = rows.map((row) => row.querySelector("[data-subagent-tracker-status]")?.textContent)
  expect(words).toEqual(["Starting", "Working", "Needs permission", "Waiting for your answer", "Done", "Failed", "Stopped", "Reconnecting"])
  expect(rowKinds(container)).toEqual(["working", "working", "working", "attention", "attention", "done", "error", "stopped", "working"])
  expect(rows[1]?.querySelector("[data-subagent-tracker-agent]")?.textContent).toBe(entries[1]?.status?.computerLabel)
  expect(rows[1]?.querySelector("[data-subagent-tracker-task]")?.textContent).toBe(entries[1]?.start.title)
  for (const row of rows) {
    const elapsed = row.querySelector("[data-subagent-tracker-elapsed]")
    expect(elapsed?.textContent).toBe("1m 5s")
    expect(elapsed?.parentElement?.classList.contains("whitespace-nowrap")).toBe(true)
  }
  expect(rows[7]?.querySelector(".ow-text-shimmer")).toBeNull()
  expect(rows[0]?.querySelector("[data-subagent-tracker-stop]")).toBeNull()
  expect(rows[1]?.querySelector("[data-subagent-tracker-stop]")?.textContent).toBe("Stop")
  await act(async () => rows[2]?.querySelector<HTMLButtonElement>("[data-subagent-tracker-review]")?.click())
  expect(opened).toEqual(["command:permission"])
  const toggle = container.querySelector<HTMLButtonElement>("[data-testid='subagent-tracker-toggle']")
  expect(toggle?.getAttribute("aria-expanded")).toBe("true")
  await act(async () => toggle?.click())
  expect(toggle?.getAttribute("aria-expanded")).toBe("false")
  await act(async () => toggle?.click())
  expect(toggle?.getAttribute("aria-expanded")).toBe("true")
})

test("a bound task can retain its terminal row during the active parent turn without listing unrelated tasks", () => {
  const done = remoteEntry("done", "idle")
  const old = remoteEntry("old", "error")
  const threads = { [done.start.key]: done, [old.start.key]: old }
  const tasks = { earlier: [], current: [], followUps: [] }
  expect(tracker.selectComposerRemoteTasks(tasks, threads, "org_test", Date.now(), owner)).toEqual([])
  expect(tracker.selectComposerRemoteTasks(tasks, threads, "org_test", Date.now(), owner, new Set([done.start.key])).map((task) => task.start.key))
    .toEqual([done.start.key])
})

test("only the current turn's sub-agents are tracked", () => {
  const messages = turn(
    [taskPart("t1", "explore", "Map the billing service", "working", "ses_a")],
    [taskPart("t0", "general", "Old task", "done", "ses_old")],
  )
  expect(tracker.currentTurnSubagentParts(messages).map((part) => part.toolCallId)).toEqual(["t1"])
  expect(tracker.currentTurnSubagentParts(messages.slice(0, 3))).toEqual([])
})

test("the header counts what needs the person first and folds finished agents together", () => {
  expect(tracker.subagentTrackerSummary(["working", "attention", "done", "stopped", "error"]).map((entry) => entry.text))
    .toEqual(["1 need you", "1 working", "1 failed", "2 done"])
})

test("no sub-agents in the turn: nothing attaches to the composer", async () => {
  const container = await render(turn([{ type: "text", text: "No helpers." }]))
  expect(container.querySelector("[data-subagent-tracker]")).toBeNull()
})

test("a sub-agent waiting on permission reads Needs permission with Review, and running ones can be stopped or opened", async () => {
  store.getState().setRunStatus(WORKSPACE, "ses_work", { type: "busy" })
  store.getState().setRunStatus(WORKSPACE, "ses_perm", { type: "busy" })
  store.getState().setWaitingRequest(WORKSPACE, "ses_perm", "permission", "per_1", true)
  const opened: string[] = []
  const stopped: string[] = []
  const container = await render(turn([
    taskPart("t1", "explore", "Map the billing service", "working", "ses_work"),
    taskPart("t2", "general", "Investigate the deployment failure", "working", "ses_perm"),
  ]), { onOpen: (id) => opened.push(id), onStop: (id) => { stopped.push(id) } })

  expect(container.querySelector("[data-subagent-tracker]")?.getAttribute("data-subagent-tracker-expanded")).toBe("true")
  expect(rowKinds(container)).toEqual(["working", "attention"])
  const workingRow = container.querySelector("[data-subagent-tracker-row='t1']")
  expect(workingRow?.querySelector(".rounded-full")).toBeNull()
  expect(workingRow?.querySelector("[data-subagent-tracker-stop]")?.textContent).toBe("Stop")
  expect(workingRow?.querySelector("[data-subagent-tracker-open]")?.textContent).toBe("Open")
  const permissionRow = container.querySelector("[data-subagent-tracker-row='t2']")
  expect(permissionRow?.querySelector("[data-subagent-tracker-status]")?.textContent).toBe("Needs permission")
  expect(permissionRow?.querySelector("[data-subagent-tracker-review]")).not.toBeNull()
  expect(container.querySelector("[data-subagent-tracker-summary]")?.textContent).toBe("1 need you, 1 working")

  await act(async () => { container.querySelector<HTMLButtonElement>("[data-subagent-tracker-row='t1'] [data-subagent-tracker-open]")?.click() })
  await act(async () => { container.querySelector<HTMLButtonElement>("[data-subagent-tracker-row='t1'] [data-subagent-tracker-stop]")?.click() })
  expect(opened).toEqual(["ses_work"])
  expect(stopped).toEqual(["ses_work"])
})

test("clicking an agent's name or task opens its chat, like Open", async () => {
  store.getState().setRunStatus(WORKSPACE, "ses_work", { type: "busy" })
  const opened: string[] = []
  const container = await render(turn([
    taskPart("t1", "explore", "Map the billing service", "working", "ses_work"),
  ]), { onOpen: (id) => opened.push(id), onStop: () => {} })

  const name = container.querySelector<HTMLButtonElement>("[data-subagent-tracker-row='t1'] [data-subagent-tracker-name-open]")
  expect(name?.textContent).toContain("Map the billing service")
  await act(async () => { name?.click() })
  expect(opened).toEqual(["ses_work"])
})

test("a completed launch row reports its child's later failure or cancellation", async () => {
  store.getState().setDelegationOutcome(WORKSPACE, "ses_late_failure", "failed");
  store.getState().setDelegationOutcome(WORKSPACE, "ses_late_stop", "stopped");
  const container = await render(turn([
    taskPart("t_late_failure", "general", "Check totals", "done", "ses_late_failure"),
    taskPart("t_late_stop", "general", "Check notes", "done", "ses_late_stop"),
  ]), { parentActive: false });
  expect(rowKinds(container)).toEqual(["error", "stopped"]);
});

test("finished, failed and stopped agents keep distinct words; several quiet agents start collapsed", async () => {
  const container = await render(turn([
    taskPart("t1", "general", "Summarize incidents", "done", "ses_done"),
    taskPart("t2", "test-runner", "Run the invoice tests", "error", "ses_err"),
    taskPart("t3", "docs-writer", "Draft migration notes", "stopped", "ses_stop"),
    taskPart("t4", "reviewer", "Review pricing copy", "done", "ses_done2"),
  ]))
  expect(rowKinds(container)).toEqual(["done", "error", "stopped", "done"])
  const words = [...container.querySelectorAll("[data-subagent-tracker-status]")].map((node) => node.textContent)
  expect(words).toEqual(["Done", "Failed", "Stopped", "Done"])
  expect(container.querySelector("[data-subagent-tracker]")?.getAttribute("data-subagent-tracker-expanded")).toBe("false")
  await act(async () => { container.querySelector<HTMLButtonElement>("[data-testid='subagent-tracker-toggle']")?.click() })
  expect(container.querySelector("[data-subagent-tracker]")?.getAttribute("data-subagent-tracker-expanded")).toBe("true")
})

test("once the turn has ended and every agent settled, the list goes away", async () => {
  const container = await render(turn([
    taskPart("t1", "general", "Summarize incidents", "done", "ses_done_idle"),
  ]), { parentActive: false })
  expect(container.querySelector("[data-subagent-tracker]")).toBeNull()
})

async function renderListed(messages: UIMessage[], keepEarlier: boolean) {
  const container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  function Listed(props: { messages: UIMessage[] }) {
    const parts = tracker.useComposerSubagentParts(props.messages, WORKSPACE, { enabled: true, keepEarlier })
    return <output data-listed={parts.map((part) => part.toolCallId).join(",")} />
  }
  const listed = () => container.querySelector("output")?.getAttribute("data-listed") ?? ""
  await act(async () => root?.render(<Listed messages={messages} />))
  return { listed, rerender: (next: UIMessage[]) => act(async () => root?.render(<Listed messages={next} />)) }
}

test("a follow-up keeps an earlier turn's helper listed while it still works, only with keepEarlier", async () => {
  store.getState().setRunStatus(WORKSPACE, "ses_bg_running", { type: "busy" })
  const messages = turn(
    [{ type: "text", text: "It's Thursday." }],
    [taskPart("t_bg", "general", "Review release notes", "done", "ses_bg_running"), taskPart("t_old", "general", "Old task", "done", "ses_bg_idle")],
  )
  expect(tracker.earlierTurnSubagentParts(messages).map((part) => part.toolCallId)).toEqual(["t_bg", "t_old"])
  expect((await renderListed(messages, true)).listed()).toBe("t_bg")
  await act(async () => root?.unmount())
  root = null
  expect((await renderListed(messages, false)).listed()).toBe("")
})

test("an earlier helper known only to the engine status cache is still covered by the tracker", async () => {
  const { statusKey } = await import("../src/react-app/domains/session/sync/session-sync")
  const { getReactQueryClient } = await import("../src/react-app/infra/query-client")
  const queryClient = getReactQueryClient()
  const key = statusKey(WORKSPACE, "ses_status_only")
  queryClient.setQueryData(key, { type: "busy" })
  try {
    const view = await renderListed(turn([], [taskPart("status_only", "general", "Review notes", "done", "ses_status_only")]), true)
    expect(view.listed()).toBe("status_only")
  } finally {
    await act(async () => queryClient.removeQueries({ queryKey: key }))
  }
})

test("an earlier helper that finishes mid-turn stays listed until the next turn", async () => {
  store.getState().setRunStatus(WORKSPACE, "ses_bg_finishing", { type: "busy" })
  const earlier = [taskPart("t_fin", "general", "Review release notes", "done", "ses_bg_finishing")]
  const messages = turn([{ type: "text", text: "Working on it." }], earlier)
  const view = await renderListed(messages, true)
  expect(view.listed()).toBe("t_fin")
  await act(async () => store.getState().setRunStatus(WORKSPACE, "ses_bg_finishing", { type: "idle" }))
  await view.rerender([...messages])
  expect(view.listed()).toBe("t_fin")
  await view.rerender([...messages, { id: "u2", role: "user", parts: [{ type: "text", text: "Next." }] }])
  expect(view.listed()).toBe("")
})

test("an idle parent's hidden tracker reappears when a child starts or needs attention", async () => {
  const child = "ses_late"
  const messages = turn([taskPart("late", "general", "Review notes", "done", child)])
  const container = await render(messages, { parentActive: false })
  const visible = () => container.querySelector("[data-subagent-tracker]:not([hidden])")
  expect(visible()).toBeNull()
  await act(async () => store.getState().setRunStatus(WORKSPACE, child, { type: "busy" }))
  expect(visible()?.querySelector("[data-subagent-tracker-summary]")?.textContent).toBe("1 working")
  await act(async () => store.getState().setWaitingRequest(WORKSPACE, child, "question", "q_late", true))
  expect(visible()?.querySelector("[data-subagent-tracker-summary]")?.textContent).toBe("1 need you")
})

test("an open chat shows its engine jobs alongside remote agents even with partial history", async () => {
  const { ComposerBackgroundTasks, composerBackgroundTasks } = await import("../src/react-app/domains/session/surface/composer/composer-background-tasks")
  const startedAt = Date.now() - 12_000
  const jobs = [
    { id: "job_known", kind: "subagent", childSessionId: "ses_known", agent: "general", label: "Existing helper", startedAt },
    { id: "job_missing", kind: "subagent", childSessionId: "ses_missing", agent: "general", label: "Recovered helper", startedAt },
    { id: "sh_export", kind: "shell", shellId: "sh_export", label: "export report", startedAt },
    { id: "cm_script", kind: "codemode", label: "Code Mode script", startedAt },
  ] as const
  const messages = turn([], [taskPart("known", "general", "Existing helper", "done", "ses_known")])
  const remote = remoteEntry("other_computer", "running")
  remoteStore.setState({ threads: { [remote.start.key]: remote } })
  const shells = [{ id: "sh_export", sessionId: "parent", command: "export report", startedAt, observedAt: startedAt }]
  function ComposerActivity({ running }: { running: boolean }) {
    const activeJobs = running ? jobs : []
    const parts = tracker.useComposerSubagentParts(messages, WORKSPACE, { enabled: true, keepEarlier: true, jobs: activeJobs })
    return <>
      <tracker.ComposerSubagentTracker messages={messages} parts={parts} jobs={activeJobs} workspaceId={WORKSPACE}
        parentActive={false} syncDegraded={false} onStopSubagentSession={() => {}}
        remote={{ owner, tasks: [{ start: remote.start, startedAt }] }} />
      <ComposerBackgroundTasks tasks={composerBackgroundTasks(running ? shells : [], activeJobs)} syncDegraded={false} />
    </>
  }
  const container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<ComposerActivity running />))
  const agents = container.querySelector("[data-subagent-tracker]:not([hidden])")
  expect(agents?.querySelector("[data-subagent-tracker-summary]")?.textContent).toBe("3 working")
  expect(agents?.querySelectorAll("[data-subagent-session-id]")).toHaveLength(2)
  expect(agents?.querySelector("[data-subagent-session-id='ses_missing']")?.textContent).toContain("Recovered helper")
  expect(agents?.querySelectorAll("[data-subagent-tracker-remote]")).toHaveLength(1)
  expect([...container.querySelectorAll("[data-background-task-command]")].map(node => node.textContent).sort())
    .toEqual(["Code Mode script", "export report"])
  await act(async () => root?.render(<ComposerActivity running={false} />))
  expect(container.querySelectorAll("[data-subagent-session-id], [data-background-task]")).toHaveLength(0)
  expect(container.querySelector("[data-subagent-tracker-summary]")?.textContent).toBe("1 working")
})

test("a running child keeps the idle tracker visible before row reports and despite a terminal tool result", async () => {
  const childSessionId = "ses_running_past_error"
  const messages = turn([taskPart("previous_error", "general", "Review notes", "error", childSessionId)])
  const jobs = [{ id: "job_error", kind: "subagent", childSessionId, agent: "general", label: "Review notes", startedAt: 1 }] as const
  const container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  const visible = () => container.querySelector("[data-subagent-tracker]:not([hidden])")
  const rowKindsReported: (string | null | undefined)[] = []
  function Activity() {
    useLayoutEffect(() => { rowKindsReported.push(visible()?.querySelector("[data-subagent-tracker-summary]")?.textContent) }, [])
    return <tracker.ComposerSubagentTracker messages={messages} jobs={jobs} workspaceId={WORKSPACE}
      parentActive={false} syncDegraded={false} onStopSubagentSession={() => {}} />
  }
  await act(async () => root?.render(<Activity />))
  expect(rowKindsReported).toEqual(["1 working"])
  expect(visible()?.querySelector("[data-subagent-tracker-stop]")).not.toBeNull()
  expect(visible()?.querySelector("[data-subagent-tracker-stop-all]")).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>("[data-testid='subagent-tracker-toggle']")?.click())
  expect(visible()?.querySelector("[data-subagent-tracker-stop-all]")?.textContent).toBe("Stop")
})

test("Stop all reports successful stops, restores focus, and clears the marker on restart", async () => {
  const stoppedId = "ses_batch_stopped"
  const failedId = "ses_batch_failed"
  const pending = Promise.withResolvers<void>()
  for (const id of [stoppedId, failedId]) store.getState().setRunStatus(WORKSPACE, id, { type: "busy" })
  const messages = turn([stoppedId, failedId].map((id) => ({
    ...taskPart(`call_${id}`, "general", "Review notes", "done", id), state: "output-available", output: "Started in background",
  })))
  const container = await render(messages, { onStop: (id) => {
    if (id === failedId) throw new Error("Stop failed")
    return pending.promise
  } })
  const stop = container.querySelector<HTMLButtonElement>("[data-subagent-tracker-stop-all]")!
  const toggle = container.querySelector<HTMLButtonElement>("[data-testid='subagent-tracker-toggle']")!
  const status = (id: string) => container.querySelector(`[data-subagent-session-id='${id}'] [data-subagent-tracker-status]`)?.textContent
  stop.focus()
  expect(document.activeElement).toBe(stop)
  await act(async () => stop.click())
  expect(document.activeElement).toBe(stop)
  expect(stop.getAttribute("aria-disabled")).toBe("true")
  await act(async () => pending.resolve())
  expect(status(stoppedId)).toBe("Working")
  await act(async () => store.getState().setRunStatus(WORKSPACE, stoppedId, { type: "idle" }))
  expect(status(stoppedId)).toBe("Stopped")
  expect(container.querySelector("[data-subagent-tracker-stop-all]")).toBeNull()
  expect(document.activeElement).toBe(toggle)
  await act(async () => store.getState().setRunStatus(WORKSPACE, failedId, { type: "idle" }))
  expect(status(failedId)).toBe("Done")
  await act(async () => store.getState().setRunStatus(WORKSPACE, stoppedId, { type: "busy" }))
  expect(status(stoppedId)).toBe("Working")
  await act(async () => store.getState().setRunStatus(WORKSPACE, stoppedId, { type: "idle" }))
  expect(status(stoppedId)).toBe("Done")
})

test("Stop all reaches every local child beyond the loaded page and stays disabled until the batch settles", async () => {
  const childIds = ["ses_page_one", "ses_page_two", "ses_recovered_one", "ses_recovered_two", "ses_recovered_three"]
  const jobs = childIds.map((childSessionId) => ({
    id: `job_${childSessionId}`, kind: "subagent" as const, childSessionId, agent: "general", label: "Review notes", startedAt: 1,
  }))
  const messages = turn(childIds.slice(0, 2).map((id) => taskPart(`call_${id}`, "general", "Review notes", "done", id)))
  const stopped: string[] = []
  const pending = Promise.withResolvers<void>()
  const onStop = (id: string) => {
    stopped.push(id)
    if (id === childIds[0]) throw new Error("Already stopped")
    return id === childIds.at(-1) ? pending.promise : undefined
  }
  const remote = remoteEntry("remote_stop_all", "running")
  remoteStore.setState({ threads: { [remote.start.key]: remote } })
  function Activity({ syncDegraded = false, includeLocal = true }: { syncDegraded?: boolean; includeLocal?: boolean }) {
    const parts = tracker.useComposerSubagentParts(messages, WORKSPACE, { enabled: includeLocal, keepEarlier: true, jobs })
    return <tracker.ComposerSubagentTracker messages={messages} parts={parts} jobs={jobs} workspaceId={WORKSPACE}
      parentActive={false} syncDegraded={syncDegraded} onStopSubagentSession={onStop} includeLocal={includeLocal}
      remote={{ owner, tasks: [{ start: remote.start, startedAt: remote.activeSince }] }} />
  }
  const container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<Activity />))
  const toggle = container.querySelector("[data-testid='subagent-tracker-toggle']")
  const button = () => container.querySelector<HTMLButtonElement>("[data-subagent-tracker]:not([hidden]) [data-subagent-tracker-stop-all]")
  expect(toggle?.getAttribute("aria-expanded")).toBe("false")
  expect(toggle?.nextElementSibling).toBe(button()!)
  expect(button()?.textContent).toBe("Stop all")
  await act(async () => button()?.click())
  expect(stopped).toEqual(childIds)
  expect(button()?.getAttribute("aria-disabled")).toBe("true")
  expect(button()?.textContent).toBe("Stopping…")
  await act(async () => button()?.click())
  expect(stopped).toEqual(childIds)
  await act(async () => pending.resolve())
  expect(button()?.getAttribute("aria-disabled")).toBe("false")
  expect(button()?.textContent).toBe("Stop all")
  await act(async () => root?.render(<Activity syncDegraded />))
  expect(button()).toBeNull()
  await act(async () => root?.render(<Activity includeLocal={false} />))
  expect(button()).toBeNull()
  expect(container.querySelectorAll("[data-subagent-session-id]")).toHaveLength(0)
  expect(container.querySelectorAll("[data-subagent-tracker-remote]")).toHaveLength(1)
})
