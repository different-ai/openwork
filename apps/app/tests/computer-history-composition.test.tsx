import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test"
import { act, type ComponentProps, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { compose, createPartHost, partDefinitions, PublicParts, type UI } from "@openwork/ui/modules"
import type { ComputerCrewMember } from "@openwork/types/desktop-ipc"
import { collectComputerSessionHistory, type ComputerSessionHistory as History } from "../src/lib/computer-session-history"
import { inspectPresentation } from "../src/react-app/kernel/modules/presentation"
import { computerHistoryMessages } from "../test-fixtures/computer-session-history-data"

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
const { createRoot } = await import("react-dom/client")
const { ComputerSessionHistory } = await import("../src/components/chat/computer-session-history")
const { ComputerCrewCard } = await import("../src/components/chat/computer-crew")
const { DropdownMenuItem } = await import("../src/components/ui/dropdown-menu")
const { TooltipProvider } = await import("../src/components/ui/tooltip")
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
let container: HTMLElement
let root: Root
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  container = document.body.appendChild(document.createElement("div"))
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
})
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister() })

function plan(computers: UI["computers"]) {
  const app = { id: "office", version: "1", name: "Office" }
  return compose({ ...app, sources: [{ ...app, entry: "ui.tsx", digest: "sample", files: [], permissions: [], features: {
    timeline: { ui: { computers } },
  } }] }, { app, workspaceId: "test", recording: false })
}

function review(history: NonNullable<UI["computers"]>["history"]) {
  const { parts, report } = plan({ history })
  expect(report.features[0]?.error).toBeUndefined()
  const host = createPartHost(parts)
  const environment = { host }
  const draw = (children: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment} plan={parts}><TooltipProvider>{children}</TooltipProvider></PublicParts>,
  ))
  const restore = (path?: string) => act(async () => {
    const next = new Map(parts)
    if (path) next.delete(path)
    else next.clear()
    host.commit(next)
  })
  const inspect = () => inspectPresentation(report.tree, host)
  return { draw, host, inspect, restore }
}

const images = [1, 2, 3].map(index => "data:image/png;base64," + btoa("private-capture-" + index))
function fixture(): History {
  const history = collectComputerSessionHistory(computerHistoryMessages(images))
  if (!history) throw new Error("Missing history")
  return {
    ...history, id: "private-history", apps: ["private-editor", "private-browser"], purpose: "private-purpose", latest: "private-latest",
    frames: history.frames.map(frame => ({
      ...frame, app: "private-editor", label: "private-label", thinking: "private-details", marks: [{ kind: "point", x: 731, y: 452 }],
    })),
  }
}

function card(history: History, extras: Partial<ComponentProps<typeof ComputerSessionHistory>> = {}) {
  return <ComputerSessionHistory key={history.id} history={history} active={false} renderAction={() => <div>private-tool</div>} {...extras} />
}

function query<T extends HTMLElement = HTMLElement>(selector: string) {
  const match = document.querySelector<T>(selector)
  if (!match) throw new Error("Missing " + selector)
  return match
}
const button = (label: string) => query<HTMLButtonElement>('button[aria-label="' + label + '"]')
const click = (target: HTMLElement) => act(async () => target.click())
const expand = () => click(button("View computer session history"))
const scrub = (slider: HTMLInputElement, index: number) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, String(index))
  slider.dispatchEvent(new Event("input", { bubbles: true }))
})

test("history contributions cannot replace screenshots, actions, viewing controls or file operations", () => {
  for (const path of [
    "computers.history", "computers.history.preview", "computers.history.live", "computers.history.crew.member",
    "computers.history.files", "computers.history.files.menu.open", "computers.history.files.menu.reveal",
    "computers.history.files.menu.attach", "computers.history.summary", "computers.history.frame",
    "computers.history.frame.details", "computers.history.frame.unavailable", "computers.history.playback.play",
    "computers.history.playback.scrubber", "computers.history.playback.speed", "computers.history.actions.list",
  ] as const) {
    expect(partDefinitions[path].preserve).toBe(true)
    expect(partDefinitions[path].fields).toEqual([])
    expect(partDefinitions[path].data).not.toContain("invoke")
  }
  for (const key of ["render", "wrap", "visible", "invoke", "action", "label"]) {
    const override = { [key]: key === "label" ? "Hide" : key === "visible" ? false : () => null }
    const result = plan({ history: { live: override } })
    expect(result.report.features[0]?.error).toBeDefined()
    expect(result.parts.size).toBe(0)
  }
})

test("the native capture, marks, slider focus and disclosed tools survive selective restoration", async () => {
  const observed: object[] = []
  const note = { after: [{ id: "help", render: (props: object) => { observed.push(props); return null } }] }
  const { draw, inspect, host, restore } = review({
    ...note,
    disclosure: { icon: () => <span data-testid="caret" /> },
    preview: note,
    frame: { ...note, details: note },
    summary: {
      ...note, count: { render: ({ count }) => <span>{count} steps</span> },
      duration: { wrap: ({ children }) => <em>{children}</em> },
    },
    playback: {
      play: note, speed: note, scrubber: note,
      position: { render: ({ position, count }) => <output>View {position} of {count}</output> },
    },
    actions: { open: { icon: () => <span data-testid="details" /> }, list: note },
  })
  await draw(card(fixture()))
  const trigger = button("View computer session history")
  expect(trigger.querySelector('[data-testid="caret"]')).not.toBeNull()
  expect(host.count("computers.history.frame")).toBe(0)
  expect(host.count("computers.history.preview")).toBe(1)
  await expand()
  expect(container.textContent).toContain("4 steps")
  expect(query("em").textContent).toBe("4s")
  expect(query("output").textContent).toBe("View 3 of 3")
  expect(query("[data-computer-session-description]").textContent).toBe("private-purpose")
  const slider = query<HTMLInputElement>('input[type="range"]')
  await scrub(slider, 1)
  expect(query("output").textContent).toBe("View 2 of 3")
  const image = query<HTMLImageElement>('img[role="img"]')
  await act(async () => {
    Object.defineProperties(image, { naturalWidth: { value: 1000 }, naturalHeight: { value: 750 } })
    image.dispatchEvent(new Event("load"))
  })
  expect(query("[data-computer-action-marks] circle").getAttribute("cx")).toBe("731")
  expect(image.getAttribute("src")).toBe(images[1])
  expect(button("View computer actions").querySelector('[data-testid="details"]')).not.toBeNull()
  await click(button("View computer actions"))
  expect(container.textContent).toContain("private-tool")
  expect(observed).toContainEqual({ expanded: true, running: false })
  expect(JSON.stringify(observed)).not.toMatch(/private-|data:image|marks|\b731\b|native|children/)
  expect(JSON.stringify(inspect())).not.toMatch(/private-|data:image/)
  await act(async () => slider.focus())
  await restore("computers.history.playback.position")
  expect(document.activeElement).toBe(slider)
  expect(query("[data-computer-view-count]").textContent).toBe("2 / 3")
  expect(container.textContent).toContain("4 steps")
  await restore()
  expect(container.textContent).toContain("4 actions")
  expect(container.textContent).toContain("private-tool")
  expect(query('img[role="img"]')).toBe(image)
  expect(document.activeElement).toBe(slider)
  expect(slider.value).toBe("1")
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
})

test("playback stays disabled for one view and a failed capture pauses the real timer", async () => {
  const observed: object[] = []
  const { draw, restore } = review({
    playback: {
      play: { after: [{ id: "guide", render: props => { observed.push(props); return <button data-testid="guide">Help</button> } }] },
      speed: { after: [{ id: "rate", render: props => <output>{props.speed}x</output> }] },
    },
    frame: { unavailable: { after: [{ id: "recovery", render: () => <span>Browse earlier views</span> }] } },
  })
  const history = fixture()
  await draw(card({ ...history, frames: history.frames.slice(0, 1) }))
  await expand()
  expect(button("Play captured views").disabled).toBe(true)
  expect(button("Playback speed 1×").disabled).toBe(true)
  expect(query<HTMLInputElement>('input[type="range"]').disabled).toBe(true)
  expect(observed).toContainEqual({ playing: false, disabled: true })
  await draw(card(history))
  await click(query('[data-testid="guide"]'))
  expect(button("Play captured views").disabled).toBe(false)
  await click(button("Playback speed 1×"))
  expect(query("output").textContent).toBe("2x")
  await click(button("Play captured views"))
  expect(observed).toContainEqual({ playing: true, disabled: false })
  expect(query("[data-computer-view-count]").textContent).toBe("1 / 3")
  await act(async () => { query('img[role="img"]').dispatchEvent(new Event("error")) })
  expect(button("Play captured views").disabled).toBe(false)
  const warning = query('[role="status"]')
  expect(warning.textContent).toContain("This view is unavailable")
  expect(container.textContent).toContain("Browse earlier views")
  await restore()
  expect(query('[role="status"]')).toBe(warning)
  await scrub(query<HTMLInputElement>('input[type="range"]'), 2)
  expect(query('img[role="img"]').getAttribute("src")).toBe(images[2])
  expect(button("Playback speed 2×").disabled).toBe(false)
})

test("duplicate file names keep their own native menu and lose all actions when access disappears", async () => {
  const history = fixture()
  history.savedFiles = ["one", "two", "three"].map(folder => ({ path: "/private-" + folder + "/example.txt", name: "example.txt", bytes: 8421 }))
  const open = mock((_path: string) => {})
  const reveal = mock((_path: string) => {})
  const attach = mock((_path: string) => {})
  const observed: object[] = []
  const { draw, host, inspect, restore } = review({ files: {
    row: {
      icon: () => <span data-testid="file-icon" />,
      after: [{ id: "hint", render: props => { observed.push(props); return !props.hasMenu && <span>Read only</span> } }],
    },
    menu: {
      icon: () => <span data-testid="more" />,
      attach: { after: [{ id: "about", render: props => { observed.push(props); return <DropdownMenuItem>About files</DropdownMenuItem> } }] },
    },
    toggle: { label: "Toggle files" },
  } })
  await draw(card(history, { fileActions: { open, reveal, attach } }))
  const toggle = query("[data-computer-saved-files-toggle]")
  expect(toggle.textContent).toBe("Toggle files")
  expect(host.count("computers.history.files.row")).toBe(2)
  await click(toggle)
  expect(document.querySelectorAll('[data-testid="file-icon"]')).toHaveLength(3)
  expect(host.count("computers.history.files.menu")).toBe(3)
  const second = query('[data-computer-saved-file]:nth-child(2) button')
  expect(second.querySelector('[data-testid="more"]')).not.toBeNull()
  const item = (label: string) => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)
    if (!found) throw new Error("Missing menu item " + label)
    return found
  }
  await click(second)
  await click(item("About files"))
  expect(attach).not.toHaveBeenCalled()
  await click(second)
  await click(item("Attach to chat"))
  expect(attach.mock.calls).toEqual([["/private-two/example.txt"]])
  await click(second)
  const stale = item("Open")
  expect(observed.flatMap(Object.keys).every(field => field === "Icon" || field === "hasMenu")).toBe(true)
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/private-|example\.txt|8421/)
  await draw(card(history))
  expect(host.count("computers.history.files.menu")).toBe(0)
  expect(container.textContent).toContain("Read only")
  expect(stale.isConnected).toBe(false)
  await click(stale)
  await restore()
  expect(open).not.toHaveBeenCalled()
  expect(reveal).not.toHaveBeenCalled()
  expect(toggle.textContent).toBe("Show fewer")
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  expect(document.querySelectorAll("[data-computer-saved-file]")).toHaveLength(3)
})

test("live viewing and per-agent controls never pass names, frames or callbacks to additions", async () => {
  const history = fixture()
  const member: ComputerCrewMember = {
    sessionId: "private-session", name: "private-name", app: "private-app", color: "blue", state: "paused", intent: "private-intent",
    frame: { mimeType: "image/jpeg", data: btoa("private-image"), width: 640, height: 480 },
  }
  const other: ComputerCrewMember = { ...member, sessionId: "private-other", state: "done" }
  const onWatch = mock((_next: boolean) => {})
  const onOpen = mock((_member: ComputerCrewMember) => {})
  const observed: object[] = []
  const { draw, inspect, restore, host } = review({
    live: { after: [{ id: "help", render: props => { observed.push(props); return <button data-testid="view-help">Viewing guide</button> } }] },
    crew: {
      heading: { render: ({ active }) => <h3>{active ? "Team activity" : "Finished"}</h3> },
      member: { after: [{ id: "policy", render: props => {
        observed.push(props)
        return props.state === "paused" ? <button data-testid="pause-guide">Guide</button> : null
      } }] },
    },
  })
  await draw(card(history, { active: true, live: { watching: false, onWatch }, crew: { members: [member, other], onOpen } }))
  const watch = query('[aria-pressed="false"]')
  const paused = query('[data-computer-crew-member="paused"]')
  expect(host.count("computers.history.crew.member")).toBe(2)
  await click(query('[data-testid="view-help"]'))
  await click(query('[data-testid="pause-guide"]'))
  expect(onWatch).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
  await click(watch)
  expect(onWatch.mock.calls).toEqual([[true]])
  expect(observed).toContainEqual({ state: "paused" })
  expect(observed).toContainEqual({ watching: false })
  expect(observed.flatMap(Object.keys).every(field => field === "state" || field === "watching")).toBe(true)
  expect(JSON.stringify([observed, inspect()])).not.toMatch(/private-|data:image/)
  await draw(card(history, { crew: { members: [other], onOpen } }))
  expect(watch.isConnected).toBe(false)
  expect(paused.isConnected).toBe(false)
  await click(watch)
  await click(paused)
  expect(onOpen).not.toHaveBeenCalled()
  expect(onWatch).toHaveBeenCalledTimes(1)
  await draw(<ComputerCrewCard members={[member]} onOpen={onOpen} />)
  expect(query("h3").textContent).toBe("Team activity")
  await draw(<ComputerCrewCard members={[other]} onOpen={onOpen} />)
  expect(query("h3").textContent).toBe("Finished")
  await restore()
  expect(container.textContent).toContain("Agents used computer")
  await click(query('[data-computer-crew-member="done"]'))
  expect(onOpen.mock.calls).toEqual([[other]])
})

test("an empty timeline retains the action disclosure and accessible name after a label reset", async () => {
  const { draw, restore, host } = review({
    frame: { empty: { render: () => <p>Captures unavailable</p> } },
    actions: { show: { label: "Review steps" } },
  })
  await draw(card({ ...fixture(), frames: [] }))
  await expand()
  expect(host.count("computers.history.playback.play")).toBe(0)
  expect(container.textContent).toContain("Captures unavailable")
  const disclosure = button("Review steps")
  expect(disclosure.textContent).toBe("Review steps")
  await click(disclosure)
  expect(container.textContent).toContain("private-tool")
  await restore()
  expect(button("View computer actions")).toBe(disclosure)
  expect(disclosure.textContent).toBe("View actions")
  expect(disclosure.getAttribute("aria-expanded")).toBe("true")
  expect(container.textContent).toContain("No captured views in this session.")
})

test("restoring a file menu keeps the focused native item and the platform reveal command", async () => {
  const history = fixture()
  history.savedFiles = [{ path: "/private-folder/example.txt", name: "example.txt", bytes: 120 }]
  const reveal = mock((_path: string) => {})
  const { draw, restore } = review({ files: { menu: {
    icon: () => <span data-testid="menu-icon" />,
    open: { before: [{ id: "about", render: () => <DropdownMenuItem>About documents</DropdownMenuItem> }] },
  } } })
  await draw(card(history, { os: "windows", fileActions: { open: () => {}, attach: () => {}, reveal } }))
  const trigger = button("Actions for example.txt")
  await click(trigger)
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === "Reveal in File Explorer")
  if (!item) throw new Error("Missing platform reveal item")
  await act(async () => item.focus())
  expect(document.activeElement).toBe(item)
  await restore()
  expect(document.activeElement).toBe(item)
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(3)
  expect(document.querySelector('[data-testid="menu-icon"]')).toBeNull()
  await click(item)
  expect(reveal.mock.calls).toEqual([["/private-folder/example.txt"]])
})
