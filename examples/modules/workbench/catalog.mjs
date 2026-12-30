import { publicNames } from "./contracts.mjs"
import { sessions } from "./sessions.mjs"
import { projects } from "./projects.mjs"
import { player } from "./player/operations.mjs"
import { screens } from "./slides/pair.mjs"
import { inbox, recordingAPI } from "./review/inbox.mjs"
import { fleet } from "./fleet/broker.mjs"
import { gateway } from "./gateway.mjs"
import { studio } from "./render/studio.mjs"
import { lighting } from "./render/lighting.mjs"
import { invoices } from "./accounts/invoices.mjs"
import { reports } from "./accounts/export.mjs"
import { territory, territoryAssets } from "./territory.mjs"
import { home } from "./home/operations.mjs"
import { memory, memoryAssets } from "./memory/search.mjs"
import { visits, deskAssets } from "./desk/visits.mjs"
import { workspace } from "./workspace.mjs"
import { forma } from "./sound/forma.mjs"
import { daybook, soundAssets } from "./sound/notes.mjs"
import { launcherAssets } from "./launcher.mjs"
import { sessionAssets } from "./session-assets.mjs"
import { projectAssets } from "./project-assets.mjs"
import { screeningAssets } from "./screening.mjs"
import { homeAssets } from "./home/assets.mjs"
import { accountAssets } from "./accounts/assets.mjs"
import { fleetAssets } from "./fleet/assets.mjs"
import { renderAssets } from "./render/assets.mjs"

export function catalog(rendering, speech = false, sample) {
  const modules = [workspace, sessions, projects, player, inbox, screens, fleet, gateway, territory,
    home, invoices, reports, memory, daybook, forma, visits, ...(rendering ? [lighting, studio] : [])]
  const all = [...publicNames(modules), recordingAPI.action]
  const assets = new Map()
  for (const provide of [launcherAssets, sessionAssets, projectAssets, () => screeningAssets(sample), homeAssets,
    accountAssets, territoryAssets, fleetAssets, memoryAssets, soundAssets, deskAssets, ...(rendering ? [renderAssets] : [])]) {
    for (const [path, file] of provide()) {
      const existing = assets.get(path)
      if (existing && (!existing.body.equals(file.body) || file.type !== existing.type)) throw new Error("Duplicate view " + path)
      assets.set(path, file)
    }
  }
  const view = (view, ...requires) => ({ view, requires: requires.map(name => name + "@1") })
  const views = [
    view("frontdesk", "visits.welcome", "visits.arrive", "visits.sign"),
    view("arrivals", "visits.queue", "visits.open", "visits.receive"),
    view("inbox", "sessions.inbox", "sessions.observe", "sessions.submit", "sessions.propose"),
    view("decisions", "sessions.pending", "sessions.answer"),
    view("board", "projects.open", "projects.edit"),
    view("counter", "projects.open"),
    view("territory", "territory.stops", "territory.select", "territory.plan"),
    view("invoice", "invoices.open", "invoices.explain", "invoices.locate"),
    view("memory", "memory.find", "memory.cite", "memory.health"),
    view("home", "home.layout", "home.read", "home.history"),
    view("fleet", "fleet.catalog", "fleet.obtain", "fleet.list", "fleet.preview"),
    view("daybook", "daybook.list", "daybook.save", "daybook.open"),
    view("mixer", "daybook.audio"),
    view("transcript", "player.open", "player.control", "player.observe", "player.report"),
    view("slides", "player.control", "player.observe", "screens.invite"),
    view("review", "intake.queue", "intake.accept", "player.control"),
    ...(rendering ? [view("lighting", "lighting.inspect", "lighting.compare", "lighting.apply"),
      view("studio", "studio.open", "studio.asset")] : []),
  ]
  const visitor = ["visits.welcome@1", "visits.arrive@1", "visits.sign@1"]
  const blocked = new Set([...visitor, "intake.catalog@1", "intake.index@1", "intake.pending@1", "intake.publish@1",
    "invoices.import@1", "projects.tested@1", recordingAPI.action, ...(speech ? [] : ["daybook.transcribe@1"])])
  const standard = all.filter(action => !blocked.has(action))
  const selected = names => all.filter(action => names.includes(action.split(".")[0]))
  const work = selected(["workspace", "player", "screens", "territory"])
  const roles = {
    lobby: ["workspace.open@1", ...visitor],
    owner: standard,
    editor: standard.filter(action => !action.startsWith("lighting.") && !action.startsWith("studio.") && !action.startsWith("reports.") && !["memory.forget@1", "home.schedule@1", "home.cancel@1"].includes(action)),
    reviewer: [...work, "projects.open@1", "projects.approve@1", "intake.queue@1", "intake.accept@1",
      "sessions.pending@1", "sessions.answer@1", "sessions.observe@1", ...(rendering ? ["studio.open@1", "studio.asset@1"] : [])],
    helper: ["forma.open@1", "forma.adjust@1", "projects.edit@1", "projects.open@1", "sessions.submit@1", "home.switch@1", "intake.publish@1", recordingAPI.action],
    timer: ["home.layout@1", "home.switch@1", "intake.catalog@1", "intake.index@1", "intake.pending@1", "invoices.import@1", "projects.open@1", "projects.tested@1"],
  }
  return { assets, roles, modules, views, all }
}
