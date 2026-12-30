import { afterAll, afterEach, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { DynamicToolUIPart } from "ai"
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import type { ClientApp, UI } from "@openwork/ui/modules"
import type { ReadToolPart } from "../src/lib/build-in-tools"

const ownedDom = !GlobalRegistrator.isRegistered
if (ownedDom) GlobalRegistrator.register({ url: "https://web.example/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
const { createRoot } = await import("react-dom/client")
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules")
const { TextToolAggregateGroup } = await import("../src/components/chat/text-tool-aggregate-group")
const { CurrentToolLifecycleProvider } = await import("../src/components/chat/current-tool-lifecycle-context")
const { ReadFileTool, WriteFileTool } = await import("../src/components/tools/file")
const { WebsearchTool } = await import("../src/components/tools/websearch")
let mounted: { root: Root; container: HTMLElement } | undefined

afterEach(async () => {
  if (!mounted) return
  const { root, container } = mounted
  await act(async () => root.unmount())
  container.remove()
  mounted = undefined
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownedDom) await GlobalRegistrator.unregister()
})

function plan(tools: UI["tools"]) {
  const app: ClientApp = {
    id: "example", name: "Example", version: "1",
    sources: [{
      id: "reviewed", name: "Reviewed", version: "1", digest: "test", entry: "tools.tsx", files: [], permissions: [],
      features: { activity: { ui: { tools } } },
    }],
  }
  return compose(app, { app, workspaceId: "workspace", recording: false })
}

function mount(tools: UI["tools"]) {
  const { parts, report } = plan(tools)
  expect(report.features[0]?.error).toBeUndefined()
  const environment = { host: createPartHost(parts) }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  const show = (children: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment} plan={parts}>{children}</PublicParts>,
  ))
  const click = async (selector: string) => {
    const button = container.querySelector(selector)?.closest("button")
    if (!button) throw new Error("Missing disclosure " + selector)
    await act(async () => { button.focus(); button.click() })
    return button
  }
  return { container, host: environment.host, show, click }
}

function read(toolCallId: string, filePath = "/private/report.txt"): ReadToolPart {
  return {
    type: "dynamic-tool", toolName: "read", toolCallId, state: "output-available", input: { filePath },
    output: "<content>3: private contents\n(Showing lines 3-3 of 7. Use offset=4 to continue.)</content>",
  }
}

test("one read label applies to native and aggregated results without leaking filenames or parsed output", async () => {
  const received: unknown[] = []
  const { show, container, host } = mount({
    read: {
      summary: { label: "Opened", after: [{ id: "mark", render: props => { received.push(props); return null } }] },
      range: { before: [{ id: "range", render: props => { received.push(props); return null } }] },
    },
    step: { repeat: { render: ({ count }) => <span data-repeat={count} /> } },
  })
  await show(<><ReadFileTool part={read("first")} /><TextToolAggregateGroup parts={[read("second"), read("third")]} /></>)
  expect(container.firstElementChild?.textContent).toBe("Opened report.txt L3-3")
  const row = container.querySelector("[data-text-step]")
  expect(row?.textContent).toBe("Opened report.txt")
  expect(row?.getAttribute("title")).toBe("/private/report.txt")
  expect(container.querySelector("[data-repeat]")?.getAttribute("data-repeat")).toBe("2")
  expect(received).toEqual([{ label: "Opened" }, {}, { label: "Opened" }])
  await act(async () => host.commit(new Map()))
  expect(container.firstElementChild?.textContent).toBe("Read report.txt L3-3")
  expect(container.querySelector("[data-text-step]")).toBe(row)
  expect(row?.textContent).toBe("Read report.txt")
  expect(container.querySelector("[data-tool-aggregate-repeat]")?.textContent).toBe("×2")
})

test("file labels are independent and never turn pending or failed operations into successes", async () => {
  const { show, container, host } = mount({
    read: { summary: { label: "Opened" }, directory: { label: "Enumerated" } },
    write: { summary: { label: "Saved" } },
  })
  const directory = { type: "dynamic-tool", toolName: "read", toolCallId: "directory", input: { filePath: "/private/docs" } } as const
  const write = { type: "dynamic-tool", toolName: "write", toolCallId: "write", input: { filePath: "/private/new.txt", content: "private" } } as const
  await show(<>
    <ReadFileTool part={{ ...directory, state: "input-available" }} />
    <WriteFileTool part={{ ...write, state: "input-available" }} />
  </>)
  expect(container.innerHTML).toBe("")
  await show(<>
    <ReadFileTool part={{ ...directory, state: "output-error", errorText: "private error" }} />
    <WriteFileTool part={{ ...write, state: "output-error", errorText: "private error" }} />
  </>)
  expect(container.textContent).toBe("Read attempted docsWrite attempted new.txt")
  expect(host.count("tools.read.error")).toBe(1)
  expect(host.count("tools.write.error")).toBe(1)
  await show(<>
    <ReadFileTool part={{ ...directory, state: "output-available", output: "<type>directory</type><entries>private</entries>" }} />
    <WriteFileTool part={{ ...write, state: "output-available", output: "private output" }} />
  </>)
  expect(container.textContent).toBe("Enumerated docsSaved new.txt")
  await act(async () => host.commit(new Map()))
  expect(container.textContent).toBe("Listing docsWrite new.txt")
})

test("collapsed activity exposes only summary metadata, with lazy command, diff and error details that survive restore", async () => {
  const received: unknown[] = []
  const capture = (props: unknown) => { received.push(props); return null }
  const { show, container, host, click } = mount({
    group: {
      summary: { after: [{ id: "summary", render: capture }] },
      indicator: { render: ({ expanded }) => <span data-open={expanded} /> },
    },
    step: {
      command: { before: [{ id: "command", render: capture }] },
      diff: { before: [{ id: "diff", render: capture }] },
      error: { before: [{ id: "error", render: capture }] },
    },
  })
  const parts: DynamicToolUIPart[] = [
    { type: "dynamic-tool", toolName: "bash", toolCallId: "a", state: "output-available",
      input: { command: "echo private", description: "Check output" }, output: "private command output" },
    { type: "dynamic-tool", toolName: "edit", toolCallId: "b", state: "output-available",
      input: { filePath: "/private/edit.txt", oldString: "old", newString: "new" }, output: "private edit output" },
    { type: "dynamic-tool", toolName: "read", toolCallId: "c", state: "output-error",
      input: { filePath: "/private/missing.txt" }, errorText: "private error" },
    ...Array.from({ length: 6 }, (_, index) => read(String(index), "/private/file-" + index)),
  ]
  await show(<TextToolAggregateGroup parts={parts} />)
  expect(received).toEqual([{ status: "failed", count: 9, expanded: false }])
  expect(container.querySelector("[data-tool-aggregate-row]")).toBeNull()
  expect(container.querySelector("[data-open]")?.getAttribute("data-open")).toBe("false")
  const group = await click("[data-text-group-summary]")
  expect(group.getAttribute("aria-expanded")).toBe("true")
  expect(container.querySelectorAll("[data-tool-aggregate-row]")).toHaveLength(8)
  expect(container.querySelector("[data-open]")?.getAttribute("data-open")).toBe("true")
  expect(host.count("tools.group.showMore")).toBe(1)
  expect(host.count("tools.step.command")).toBe(0)
  expect(container.textContent).not.toContain("private error")
  await click("[data-tool-aggregate-row]:nth-child(1) button")
  await click("[data-tool-aggregate-row]:nth-child(2) button")
  const failure = await click("[data-tool-aggregate-row]:nth-child(3) button")
  expect(received.slice(1)).toEqual([
    { status: "failed", count: 9, expanded: true }, { status: "done" }, { status: "done" }, { family: "read" },
  ])
  expect(container.querySelector("[data-text-command-output]")?.textContent).toBe("private command output")
  expect(container.querySelector("[data-text-diff-card]")?.textContent).toContain("new")
  const details = container.querySelector("[data-text-technical-details]")
  expect(details?.textContent).toContain("private error")
  await act(async () => host.commit(new Map()))
  expect(document.activeElement).toBe(failure)
  expect(failure.getAttribute("aria-expanded")).toBe("true")
  expect(container.querySelector("[data-text-technical-details]")).toBe(details)
  expect(group.querySelector("[data-text-rail-chevron]")).not.toBeNull()
  await click("[data-tool-aggregate] button.w-fit")
  expect(container.querySelectorAll("[data-tool-aggregate-row]")).toHaveLength(9)
})

test("pending decisions and sandbox indicators remain visible across lifecycle changes", async () => {
  const { show, container } = mount({
    step: { summary: { after: [{ id: "status", render: ({ status }) => <span data-status={status} /> }] } },
    read: { summary: { label: "Opened" } },
  })
  const pending: DynamicToolUIPart = {
    type: "dynamic-tool", toolCallId: "pending", toolName: "read", state: "input-available",
    input: { filePath: "/private/report.txt" }, callProviderMetadata: { openwork: { sandbox: true } },
  }
  for (const activityStatus of ["responding", "waiting", "idle"] as const) {
    await show(<CurrentToolLifecycleProvider activityStatus={activityStatus} currentToolCallIds={new Set(["pending"])}>
      <TextToolAggregateGroup parts={[pending]} />
    </CurrentToolLifecycleProvider>)
    expect(container.querySelector("[data-status]")?.getAttribute("data-status")).toBe(
      activityStatus === "responding" ? "running" : activityStatus === "waiting" ? "waiting" : "unknown",
    )
    expect(container.querySelector('[data-testid="sandbox-tag"]')).not.toBeNull()
    expect(container.textContent).not.toContain("Opened")
  }
})

test("a search icon and empty label can change without replacing the native control", async () => {
  const { show, host, container } = mount({
    webSearch: { indicator: { icon: () => <span data-search-icon="" /> }, empty: { label: "No matches" } },
  })
  await show(<WebsearchTool part={{ type: "dynamic-tool", toolCallId: "search", toolName: "websearch",
    state: "output-available", input: { query: "private search" }, output: "" }} />)
  const button = container.querySelector("button")
  expect(button?.textContent).toBe("No matches")
  expect(button?.querySelector("[data-search-icon]")).not.toBeNull()
  await act(async () => host.commit(new Map()))
  expect(container.querySelector("button")).toBe(button)
  expect(button?.textContent).toBe("Web search (No results)")
  expect(button?.querySelector("[data-search-icon]")).toBeNull()
})

test("untyped contributions cannot replace protected controls, own raw results or install commands", () => {
  for (const change of [
    { group: { summary: { render: () => null } } },
    { step: { error: { wrap: () => null } } },
    { step: { command: { action: () => {} } } },
    { read: { summary: { render: () => null } } },
  ]) {
    const { parts, report } = plan(Object.assign({ bash: {} }, change as unknown))
    expect(report.features[0]?.error).toBeDefined()
    expect(parts.size).toBe(0)
  }
})

test("the quiet feature filters before aggregation while failures, consent, images and incomplete reads survive", async () => {
  const { default: quiet } = await import("../../../examples/modules/composition/quiet/tools")
  const { show, container, host, click } = mount(quiet.reads.ui.tools)
  const failed: DynamicToolUIPart = {
    type: "dynamic-tool", toolName: "read", toolCallId: "bad", state: "output-error",
    input: { filePath: "/private/unfinished.txt" }, errorText: "offline",
  }
  const denied: DynamicToolUIPart = {
    type: "dynamic-tool", toolName: "read", toolCallId: "denied", state: "output-denied",
    input: { filePath: "/private/blocked" }, approval: { id: "request", approved: false },
  }
  const ok = read("complete")
  await show(<TextToolAggregateGroup parts={[ok]} />)
  expect(container.textContent).toBe("")
  expect(container.querySelector("[data-tool-aggregate]")).toBeNull()
  const group = [ok, failed, read("complete-again"), denied]
  await show(<TextToolAggregateGroup parts={group} groupLabel="Unfiltered text" />)
  expect(container.textContent).not.toContain("Unfiltered text")
  expect(container.querySelector('[data-tool-lifecycle="failed"]')).not.toBeNull()
  await click("[data-tool-aggregate] button")
  expect(container.querySelectorAll("[data-tool-aggregate-row]")).toHaveLength(2)
  expect(container.querySelector('[data-tool-aggregate-row] [title="/private/report.txt"]')).toBeNull()
  expect(container.textContent).not.toContain("Retry")
  await act(async () => host.commit(new Map()))
  expect(container.querySelectorAll("[data-tool-aggregate-row]")).toHaveLength(4)
  expect(container.textContent).toContain("Unfiltered text")
  await act(async () => host.commit(plan(quiet.reads.ui.tools).parts))
  for (const output of [
    "<path>docs</path>\n<type>directory</type><entries>x</entries>", "<type>file</type>\n<content>x</content>",
    "Read file /demo/brief.md, lines 1-1\n1: Keep the introduction short.",
    "Read file notes, lines 2-3\n2: two\n3: ", "Read file empty, 0 lines",
    "Read directory notes, entries 1-2\nbrief.md\nplan.md", "Read directory empty, 0 entries",
  ]) {
    await show(<TextToolAggregateGroup parts={[{ type: "dynamic-tool", toolName: "read", toolCallId: "done", state: "output-available", input: {}, output }]} />)
    expect(container.querySelector("[data-tool-aggregate]")).toBeNull()
  }
  const protectedReads: DynamicToolUIPart[] = [
    ...["<content>partial</entries>", "<type>directory</type><content>error</content>",
      "Denied <entries>list</entries>", "<content>data</content> truncated",
      "Read file notes, lines 1-2\n1: partial", "Read file notes, lines 1-2\n1: one\n3: three",
      "Read file notes, lines 1-1\nPermission denied", "Read file notes, lines 1-1\n1: text\n[Output truncated. Continue reading with offset: 2]",
      "Read file notes, line 1\n1: [line 1 is too long]", "Read file notes, lines 1-1\n1: ... (line truncated to 2000 chars)",
      "Read directory notes, entries 1-2\nbrief.md",
      "Read directory notes, entries 1-1\nbrief.md\n[Output truncated. Continue reading with offset: 2]",
      "Read file notes, 0 lines\nError", "Image read successfully"].map((output, i) => ({
      type: "dynamic-tool" as const, toolName: "read", toolCallId: "unknown-" + i, state: "output-available" as const, input: {}, output,
    })),
    { ...read("photo"), callProviderMetadata: { openwork: { readImages: [{ key: "im", name: "pic", url: "data:image/png;base64,AA==" }] } } },
    { type: "dynamic-tool", toolName: "read", toolCallId: "partial", state: "output-available", input: {}, preliminary: true, output: "<content>partial</content>" },
    { type: "dynamic-tool", toolName: "read", toolCallId: "unknown", state: "output-available", input: {}, output: "unknown result" },
    { type: "dynamic-tool", toolName: "read", toolCallId: "busy", state: "input-available", input: {} },
    { type: "dynamic-tool", toolName: "read", toolCallId: "approved", state: "output-available", input: {}, output: "<content>ok</content>", approval: { id: "req", approved: true } },
    denied, failed,
  ]
  for (const entry of protectedReads) {
    await show(<TextToolAggregateGroup parts={[ok, entry]} />)
    expect(container.querySelector("[data-tool-aggregate]")?.getAttribute("data-tool-aggregate")).toBe(entry.toolCallId)
  }
  await show(<TextToolAggregateGroup parts={[ok]} thoughts={[{ text: "Before answering", afterIndex: 1, isStreaming: false }]} />)
  expect(container.querySelectorAll("[data-tool-aggregate-thought]")).toHaveLength(1)
})
