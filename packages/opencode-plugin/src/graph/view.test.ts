import assert from "node:assert/strict"
import { test } from "node:test"
import { Simulation } from "./layout.ts"
import { buildOrgGraph, nodeId } from "./model.ts"
import { BOLD, DRAWN, type Surface, clipText, hex, pack, textWidth } from "./paint.ts"
import { palette } from "./theme.ts"
import { ACME } from "./test-org.ts"
import { GraphView } from "./view.ts"

const graph = buildOrgGraph(ACME)

function rows(surface: Surface): string[] {
  const lines: string[] = []
  for (let row = 0; row < surface.rows; row++) {
    let line = ""
    for (let col = 0; col < surface.cols; col++) {
      const cell = row * surface.cols + col
      line += (surface.flags[cell] ?? 0) & DRAWN ? String.fromCodePoint(surface.chars[cell] ?? 0x20) : " "
    }
    lines.push(line)
  }
  return lines
}

function settle(view: GraphView, limit = 4000): number {
  let frames = 0
  while (view.advance(33) && frames < limit) frames++
  return frames
}

function ready(cols = 120, rowCount = 36): GraphView {
  const view = new GraphView({ mode: "dark" })
  view.resize(cols, rowCount)
  view.setGraph(graph, "Acme Corp")
  settle(view)
  return view
}

function emptyCell(view: GraphView): { x: number; y: number } {
  for (let y = 3; y < view.rows - 6; y++) {
    for (let x = 1; x < view.cols - 12; x++) {
      view.pointer({ type: "move", x, y })
      const free = view.hover === null
      view.pointer({ type: "move", x: x + 10, y: y + 4 })
      if (free && view.hover === null) {
        view.pointer({ type: "out", x: 0, y: 0 })
        return { x, y }
      }
    }
  }
  throw new Error("no empty cell")
}

function cellOf(view: GraphView, id: string): { x: number; y: number } {
  const body = view.sim.body(id)
  assert.ok(body)
  const point = view.project(body)
  return { x: Math.floor(point.x / 2), y: Math.floor(point.y / 4) }
}

test("the layout is the same every time and comes to rest", () => {
  const build = () => {
    const sim = new Simulation()
    sim.setGraph(graph.nodes, graph.edges)
    sim.settle(2000)
    return sim
  }
  const first = build()
  const second = build()
  assert.equal(first.asleep, true)
  assert.deepEqual(
    first.bodies.map((body) => [body.id, body.x, body.y]),
    second.bodies.map((body) => [body.id, body.x, body.y]),
  )
  assert.ok(first.bodies.every((body) => Number.isFinite(body.x) && Number.isFinite(body.y)))
  for (const [index, a] of first.bodies.entries()) {
    for (const b of first.bodies.slice(index + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 1)
  }
  assert.equal(first.advance(1000), false)
})

test("adding a node keeps everyone else where they were and reports the newcomer", () => {
  const sim = new Simulation()
  sim.setGraph(graph.nodes, graph.edges)
  sim.settle(2000)
  const before = sim.body(nodeId("member", "m_sam"))
  assert.ok(before)
  const at = { x: before.x, y: before.y }
  const added = sim.setGraph([...graph.nodes, { id: "agent:new" }], [...graph.edges, { from: "agent:new", to: nodeId("member", "m_sam") }])
  assert.deepEqual(added, ["agent:new"])
  assert.deepEqual({ x: before.x, y: before.y }, at)
  assert.equal(sim.asleep, false)
  const removed = sim.setGraph(graph.nodes, graph.edges)
  assert.deepEqual(removed, [])
  assert.equal(sim.body("agent:new"), undefined)
})

test("wide characters and clipping are measured in terminal cells", () => {
  assert.equal(textWidth("Acme"), 4)
  assert.equal(textWidth("日本"), 4)
  assert.equal(clipText("Engineering", 6), "Engin…")
  assert.equal(clipText("Sales", 10), "Sales")
  assert.equal(textWidth(clipText("日本語のチーム", 5)) <= 5, true)
})

test("the first frame shows the organization, its counts, the legend and the keys", () => {
  const view = ready()
  const surface = view.paint()
  const lines = rows(surface)
  assert.match(lines[0] ?? "", /◆ Acme Corp\s+19 nodes · \d+ links/)
  const text = lines.join("\n")
  assert.match(text, /1 Teams 2/)
  assert.match(text, /2 People 4/)
  assert.match(text, /4 Agents 2/)
  assert.match(lines.at(-1) ?? "", /esc close/)
  assert.match(text, /Acme Corp[\s\S]*Engineering|Engineering[\s\S]*Acme Corp/)
  assert.ok(lines.slice(1, -3).some((line) => /[⠁-⣿]/.test(line)))
  const titleCell = (lines[0] ?? "").indexOf("Acme")
  assert.equal((surface.flags[titleCell] ?? 0) & BOLD, BOLD)
})

test("models settle above people and connectors settle below them", () => {
  const sim = new Simulation()
  sim.setGraph(graph.nodes, graph.edges)
  sim.settle(2000)
  const modelY = sim.body(nodeId("model", "ip_anthropic"))?.y ?? 0
  const orgY = sim.body(nodeId("org", "org_acme"))?.y ?? 0
  const connY = sim.body(nodeId("connector", "c_slack"))?.y ?? 0
  assert.ok(modelY < orgY, `expected model (${modelY}) above org (${orgY})`)
  assert.ok(connY > orgY, `expected connector (${connY}) below org (${orgY})`)
})

test("the map goes quiet once nothing is moving", () => {
  const view = ready()
  assert.equal(view.animating, false)
  assert.equal(view.advance(33), false)
  view.key("tab")
  assert.equal(view.animating, true)
})

test("tab walks the nodes and opens a card; escape clears it, then closes", () => {
  const view = ready()
  assert.equal(view.key("tab"), "handled")
  const first = view.selected
  assert.ok(first)
  assert.equal(view.key("tab"), "handled")
  assert.notEqual(view.selected, first)
  assert.equal(view.key("shift+tab"), "handled")
  assert.equal(view.selected, first)

  view.selected = nodeId("connector", "c_linear")
  view.advance(400)
  const text = rows(view.paint()).join("\n")
  assert.match(text, /Who can use it/)
  assert.match(text, /1 team, 1 person/)

  assert.equal(view.key("escape"), "handled")
  assert.equal(view.selected, null)
  assert.equal(view.key("escape"), "close")
  assert.equal(view.key("q"), "close")
  assert.equal(view.key("z"), "ignored")
})

test("arrow keys move to a linked or nearby node", () => {
  const view = ready()
  view.key("tab")
  const start = view.selected
  for (const key of ["right", "down", "left", "up"]) assert.equal(view.key(key), "handled")
  assert.ok(view.selected)
  assert.ok(view.nodes.has(view.selected))
  assert.ok(start)
})

test("number keys hide and bring back a kind", () => {
  const view = ready()
  assert.equal(view.visible.nodes.length, 19)
  assert.equal(view.key("2"), "handled")
  assert.equal(view.hidden.has("member"), true)
  assert.equal(view.visible.nodes.length, 15)
  assert.ok(view.visible.edges.every((edge) => !edge.from.startsWith("member:") && !edge.to.startsWith("member:")))
  assert.match(rows(view.paint())[0] ?? "", /15 nodes/)
  assert.equal(view.key("2"), "handled")
  assert.equal(view.visible.nodes.length, 19)

  assert.equal(view.key("9"), "handled")
  assert.equal(view.hidden.has("routine"), true)
  assert.equal(view.key("0"), "handled")
  assert.equal(view.hidden.has("permission"), true)
  assert.equal(view.visible.nodes.length, 15)
  assert.match(rows(view.paint()).join("\n"), /9 Scheduled tasks 2[\s\S]*0 Permission sets 2/)
})

test("the pointer hovers, selects, drags a node, pans and zooms", () => {
  const view = ready()
  const target = nodeId("team", "t_eng")
  const at = cellOf(view, target)
  view.pointer({ type: "move", x: at.x, y: at.y })
  assert.equal(view.hover, target)
  view.pointer({ type: "out", x: 0, y: 0 })
  assert.equal(view.hover, null)

  view.pointer({ type: "down", x: at.x, y: at.y })
  assert.equal(view.selected, target)
  const body = view.sim.body(target)
  assert.ok(body)
  const before = { x: body.x, y: body.y }
  view.pointer({ type: "drag", x: at.x + 6, y: at.y + 2 })
  assert.equal(body.pinned, true)
  assert.notDeepEqual({ x: body.x, y: body.y }, before)
  view.pointer({ type: "up", x: at.x + 6, y: at.y + 2 })
  assert.equal(body.pinned, false)
  assert.equal(view.selected, target)
  view.key("escape")
  settle(view)

  const zoom = view.camera.zoom
  view.pointer({ type: "scroll", x: 60, y: 18, delta: -1 })
  assert.ok(view.camera.zoom > zoom)
  view.pointer({ type: "scroll", x: 60, y: 18, delta: 1 })
  view.pointer({ type: "scroll", x: 60, y: 18, delta: 1 })
  assert.ok(view.camera.zoom < zoom)
  for (let index = 0; index < 80; index++) view.pointer({ type: "scroll", x: 60, y: 18, delta: 1 })
  assert.ok(view.camera.zoom >= 0.12)
  for (let index = 0; index < 160; index++) view.pointer({ type: "scroll", x: 60, y: 18, delta: -1 })
  assert.ok(view.camera.zoom <= 4)

  const empty = emptyCell(view)
  const camera = { ...view.camera }
  view.pointer({ type: "down", x: empty.x, y: empty.y })
  view.pointer({ type: "drag", x: empty.x + 10, y: empty.y + 4 })
  view.pointer({ type: "up", x: empty.x + 10, y: empty.y + 4 })
  assert.notDeepEqual({ x: view.camera.x, y: view.camera.y }, { x: camera.x, y: camera.y })

  assert.equal(view.key("f"), "handled")
  settle(view)
  const fitted = ready()
  assert.ok(Math.abs(view.camera.zoom - fitted.camera.zoom) < 0.2)
})

test("a live update adds the newcomer without rebuilding the map", () => {
  const view = ready()
  const sam = view.sim.body(nodeId("member", "m_sam"))
  assert.ok(sam)
  const at = { x: sam.x, y: sam.y }
  const next = buildOrgGraph({
    ...ACME,
    agents: [...ACME.agents, { id: "a_new", name: "Standup notes", ownerMemberId: "m_sam", paused: false, connectorIds: [], audience: { everyone: false, teamIds: [], memberIds: [] } }],
  })
  view.setGraph(next, "Acme Corp")
  assert.deepEqual({ x: sam.x, y: sam.y }, at)
  assert.equal(view.visible.nodes.length, 20)
  assert.equal(view.animating, true)
  assert.match(rows(view.paint())[0] ?? "", /20 nodes/)
  settle(view)
  assert.equal(view.animating, false)
})

test("focused connector and member render diamond guards and spend meters in the terminal surface", () => {
  const rich = buildOrgGraph({
    ...ACME,
    maxAgentsPerMember: 5,
    models: [{ id: "ip_anthropic", name: "Claude Opus", audience: { everyone: true, teamIds: [], memberIds: [] } }],
    limits: [{ id: "p_all", name: "Weekly", audience: { everyone: true, teamIds: [], memberIds: [] }, amountMicroUsd: 50_000_000, timeframe: "week" }],
    memberSpend: [
      {
        memberId: "m_dana",
        state: "within_limit",
        buckets: [{ policyId: "p_all", timeframe: "week", allowanceMicroUsd: 50_000_000, usedMicroUsd: 18_000_000, resetAt: "2026-12-07T00:00:00.000Z", hardLimit: true }],
      },
      {
        memberId: "m_sam",
        state: "blocked",
        buckets: [{ policyId: "p_all", timeframe: "week", allowanceMicroUsd: 50_000_000, usedMicroUsd: 50_000_000, resetAt: "2026-12-07T00:00:00.000Z", hardLimit: true }],
      },
    ],
    connectors: [
      {
        id: "c_linear",
        name: "Linear",
        audience: { everyone: true, teamIds: [], memberIds: [] },
        credentialMode: "per_member",
        connectedMemberIds: ["m_dana"],
        toolPolicy: { allDisabled: false, disabledToolCount: 9, totalToolCount: 23 },
      },
    ],
  })
  const view = new GraphView({ mode: "dark" })
  view.resize(120, 42)
  view.setGraph(rich, "Acme Corp")
  settle(view)
  view.selected = nodeId("connector", "c_linear")
  view.advance(500)
  const connText = rows(view.paint()).join("\n")
  assert.match(connText, /⬖/)
  assert.match(connText, /⬥/)
  assert.match(connText, /14 of 23 tools/)
  assert.match(connText, /not signed in/)

  view.selected = nodeId("member", "m_sam")
  view.advance(500)
  const samText = rows(view.paint()).join("\n")
  assert.match(samText, /\$50 of \$50/)
  assert.match(samText, /Stopped/)
})

test("a message screen forgets the organization and ignores the map keys", () => {
  const view = ready()
  view.key("tab")
  view.note = "Live"
  view.setStatus({ kind: "message", title: "Sign in to OpenWork", lines: ["Run this in your terminal, then open the map again:", "opencode auth login openwork"] })
  assert.equal(view.title, "")
  assert.equal(view.note, "")
  assert.equal(view.selected, null)
  const lines = rows(view.paint())
  const text = lines.join("\n")
  assert.match(lines[0] ?? "", /◆ Organization/)
  assert.doesNotMatch(text, /Acme|Engineering|Dana|nodes/)
  assert.match(text, /Sign in to OpenWork/)
  assert.match(text, /opencode auth login openwork/)
  assert.match(lines.at(-1) ?? "", /esc close/)
  assert.doesNotMatch(lines.at(-1) ?? "", /filter|zoom/)

  assert.equal(view.key("tab"), "ignored")
  assert.equal(view.key("1"), "ignored")
  view.pointer({ type: "down", x: 60, y: 18 })
  assert.equal(view.selected, null)
  assert.equal(view.key("escape"), "close")
  assert.equal(view.key("q"), "close")
})

test("loading shows before any data and keeps animating", () => {
  const view = new GraphView({ mode: "dark" })
  view.resize(100, 30)
  assert.equal(view.status.kind, "loading")
  assert.equal(view.advance(33), true)
  const text = rows(view.paint()).join("\n")
  assert.doesNotMatch(text, /nodes ·/)
  assert.equal(view.key("escape"), "close")
})

test("small and tiny terminals still paint something sensible", () => {
  const small = ready(80, 24)
  const lines = rows(small.paint())
  assert.equal(lines.length, 24)
  assert.ok(lines.every((line) => [...line].length === 80))
  assert.match(lines[0] ?? "", /Acme Corp/)
  assert.match(lines.join("\n"), /Engineering|Sales/)

  const tiny = ready(20, 4)
  const tinyLines = rows(tiny.paint())
  assert.equal(tinyLines.length, 4)
  assert.match(tinyLines[0] ?? "", /Acme Corp/)
  assert.ok(tinyLines.slice(1).every((line) => line.trim() === ""))

  const none = new GraphView({ mode: "dark" })
  none.resize(0, 0)
  none.setGraph(graph, "Acme Corp")
  assert.equal(none.paint().chars.length, 0)
})

test("resizing refits the map inside the new frame", () => {
  const view = ready(120, 36)
  view.resize(60, 20)
  settle(view)
  for (const body of view.sim.bodies) {
    const point = view.project(body)
    assert.ok(point.x >= 0 && point.x <= 120, `${body.id} x ${point.x}`)
    assert.ok(point.y >= 0 && point.y <= 80, `${body.id} y ${point.y}`)
  }
})

test("the palette follows the host: its background, and readable text in light mode", () => {
  const nord = hex("#2e3440")
  const view = ready()
  view.setTheme("dark", nord)
  const dark = view.paint()
  assert.equal(dark.bg[0], pack(nord))
  assert.deepEqual(view.palette.background, nord)

  view.setTheme("light")
  const light = view.paint()
  assert.equal(light.bg[0], pack(palette("light").background))
  const luminance = (value: number) => ((value >> 16) & 255) * 0.299 + ((value >> 8) & 255) * 0.587 + (value & 255) * 0.114
  const titleCell = rows(light)[0]?.indexOf("Acme") ?? -1
  assert.ok(titleCell > 0)
  assert.ok(luminance(light.bg[titleCell] ?? 0) - luminance(light.fg[titleCell] ?? 0) > 120)
})

test("enter opens the selected node as a page, and going back returns to the map with it selected", () => {
  const view = ready()
  assert.equal(view.key("return"), "ignored")
  const sam = nodeId("member", "m_sam")
  view.selected = sam
  assert.equal(view.key("return"), "handled")
  assert.equal(view.browsing, true)
  assert.equal(view.advance(33), false)
  const lines = rows(view.paint())
  assert.match(lines[1] ?? "", /Map\s+›\s+Sam Okafor/)
  const text = lines.join("\n")
  assert.match(text, /● Sam Okafor\s+PERSON/)
  assert.match(text, /AGENTS 2[\s\S]*Bug triage\s+through Engineering[\s\S]*SCHEDULED TASKS 1[\s\S]*Inbox sweep/)
  assert.match(lines.at(-1) ?? "", /enter open[\s\S]*back[\s\S]*m map/)
  assert.equal(view.key("escape"), "handled")
  assert.equal(view.browsing, false)
  assert.equal(view.selected, sam)
})

test("browsing follows links from a person to their task to its agent, and back again", () => {
  const view = ready()
  assert.equal(view.key("b"), "handled")
  assert.equal(view.key("2"), "handled")
  assert.deepEqual(view.browser.current?.page, { type: "list", kind: "member" })
  assert.equal(view.key("down"), "handled")
  assert.equal(view.key("up"), "handled")
  assert.equal(view.key("enter"), "handled")
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("member", "m_dana") })
  assert.equal(view.key("end"), "handled")
  assert.equal(view.key("k"), "handled")
  assert.equal(view.key("right"), "handled")
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("routine", "au_digest") })
  assert.equal(view.key("l"), "handled")
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("agent", "a_bugs") })
  assert.match(rows(view.paint())[1] ?? "", /Map\s+›\s+Everything\s+›\s+People\s+›\s+Dana Reyes \(you\)\s+›\s+Morning bug digest\s+›\s+Bug triage/)

  assert.equal(view.key("left"), "handled")
  assert.equal(view.key("backspace"), "handled")
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("member", "m_dana") })
  assert.equal(view.key("]"), "handled")
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("routine", "au_digest") })
  assert.equal(view.key("["), "handled")
  assert.equal(view.key("z"), "ignored")
  assert.equal(view.key("m"), "handled")
  assert.equal(view.browsing, false)
  assert.equal(view.selected, nodeId("member", "m_dana"))
  assert.equal(view.key("q"), "close")
})

test("a click on a node opens it, a drag does not, and a legend chip opens that list", () => {
  const view = ready()
  const target = nodeId("team", "t_eng")
  const at = cellOf(view, target)
  view.pointer({ type: "down", x: at.x, y: at.y })
  view.pointer({ type: "drag", x: at.x, y: at.y })
  view.pointer({ type: "up", x: at.x, y: at.y })
  assert.deepEqual(view.browser.current?.page, { type: "item", id: target })
  view.key("m")

  const chip = view.chips.find((entry) => entry.kind === "agent")
  assert.ok(chip)
  view.pointer({ type: "down", x: chip.col + 1, y: chip.row })
  view.pointer({ type: "up", x: chip.col + 1, y: chip.row })
  assert.deepEqual(view.browser.current?.page, { type: "list", kind: "agent" })
  assert.equal(view.hidden.has("agent"), false)
})

test("rows and breadcrumbs answer to the pointer", () => {
  const view = ready()
  view.key("b")
  const layout = view.browse()
  assert.ok(layout)
  const people = layout.rows.findIndex((row) => row.type === "link" && row.label === "People")
  view.pointer({ type: "move", x: 8, y: layout.top + people })
  assert.equal(view.browse()?.hoverRow, people)
  view.pointer({ type: "down", x: 8, y: layout.top + people })
  assert.deepEqual(view.browser.current?.page, { type: "list", kind: "member" })
  const list = view.browse()
  assert.ok(list)
  const sam = list.rows.findIndex((row) => row.type === "link" && row.label === "Sam Okafor")
  view.pointer({ type: "down", x: 8, y: list.top + sam })
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("member", "m_sam") })

  const crumbs = view.browse()?.crumbs ?? []
  assert.deepEqual(crumbs.map((crumb) => crumb.text), ["Map", "Everything", "People", "Sam Okafor"])
  const everything = crumbs[1]
  assert.ok(everything)
  view.pointer({ type: "down", x: everything.col, y: 1 })
  assert.deepEqual(view.browser.current?.page, { type: "home" })
  assert.equal(view.browser.canGoForward, true)
  view.pointer({ type: "down", x: 1, y: 1 })
  assert.equal(view.browsing, false)
})

test("a long page scrolls with the wheel and keeps the cursor in sight with the keys", () => {
  const view = new GraphView({ mode: "dark" })
  view.resize(80, 14)
  view.setGraph(graph, "Acme Corp")
  view.selected = nodeId("member", "m_dana")
  view.key("return")
  const first = view.browse()
  assert.ok(first)
  assert.ok(first.rows.length > first.height)
  assert.equal(first.scroll, 0)
  view.pointer({ type: "scroll", x: 10, y: 6, delta: 1 })
  assert.equal(view.browse()?.scroll, 3)
  for (let step = 0; step < 100; step++) view.pointer({ type: "scroll", x: 10, y: 6, delta: 1 })
  assert.equal(view.browse()?.scroll, first.rows.length - first.height)
  view.key("home")
  assert.equal(view.browse()?.scroll, 0)
  view.key("end")
  const last = view.browse()
  assert.ok(last)
  assert.ok(last.cursorRow >= last.scroll && last.cursorRow < last.scroll + last.height)
  assert.match(rows(view.paint()).join("\n"), /▲/)
})

test("a page whose item disappears in a live update steps back to what is still there", () => {
  const view = ready()
  view.key("9")
  view.key("9")
  view.key("b")
  view.key("9")
  view.key("enter")
  assert.deepEqual(view.browser.current?.page, { type: "item", id: nodeId("routine", "au_inbox") })
  view.setGraph(buildOrgGraph({ ...ACME, routines: ACME.routines.filter((routine) => routine.id !== "au_inbox") }), "Acme Corp")
  assert.deepEqual(view.browser.current?.page, { type: "list", kind: "routine" })
  assert.match(rows(view.paint()).join("\n"), /SCHEDULED TASKS|Scheduled tasks\s+1/)
})
