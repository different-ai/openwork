import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { fileURLToPath } from "node:url"
import { createHost, connect, fingerprint, listen } from "../../../packages/module-host/index.mjs"
import { catalog } from "./catalog.mjs"
import { seed, firstRecording, handbook } from "./seed.mjs"
import { noAttachments } from "./sessions.mjs"
import { bindScreen, screenActions } from "./slides/pair.mjs"
import { recordingAPI, registry } from "./review/inbox.mjs"
import { drainRecordings } from "./review/worker.mjs"
import { previewPool } from "./fleet/preview.mjs"
import { createController, serveController, sixMacs } from "./fleet/controller.mjs"
import { registerFleet } from "./fleet/broker.mjs"
import { fixtureModel } from "./model-fixture.mjs"
import { bindModel } from "./gateway.mjs"
import { startBlender } from "./render/blender.mjs"
import { bindScene } from "./render/lighting.mjs"
import { serveFarm, bindFarm } from "./render/farm.mjs"
import { sampleProjection, serveOffice } from "./accounts/export.mjs"
import { serveArchive } from "./memory/archive.mjs"
import { bindArchive } from "./memory/search.mjs"
import { rooms, wakeHome } from "./home/operations.mjs"
import { connectDevice, deviceBridge } from "./home/bridge.mjs"
import { bindSpeech } from "./sound/notes.mjs"
import { route } from "./territory.mjs"

const org = "sample"
const models = [
  { name: "local", access: "private", cents: 1000 },
  { name: "economy", access: "private", cents: 10, economy: true },
].map(model => ({ ...model, purpose: ["chat", "guide", "correct", "voice", "ocr", "embed"] }))
const roomIds = rooms.map(room => room.id)
const rules = {
  startup: { kiosk: "frontdesk" },
  desk: { devices: ["kiosk"], staff: ["owner", "editor"], brand: "North Studio", location: "Main entrance" },
  gateway: { privateOnly: true, preferEconomyAt: 2000, cap: 5000, routes: models },
  fleet: { actors: { owner: ["west"], editor: ["west"] }, budgetCents: 2000 },
  home: { owner: roomIds, editor: ["kitchen"], helper: ["living"], timer: roomIds },
  attachments: "deny", api: { approved: [fingerprint(recordingAPI)] },
  tests: { runners: ["timer"], required: ["unique-card-ids", "has-deliverables"] },
}

export async function startWorkbench({ root, port = 0, rendering = false, speech, sample, mixAgent = false, onError = error => console.error(error.message) }) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const stack = new AsyncDisposableStack()
  const use = service => { stack.defer(() => service.close()); return service }
  const file = name => join(root, name + ".sqlite")
  try {
    const { all, modules, roles, assets, views } = catalog(rendering, Boolean(speech), sample)
    const host = use(createHost({ filename: file("workspace") }))
    for (const pack of modules) host.register(pack)
    host.configure(org, { defaults: [], permitted: all, reviewers: ["reviewer"], rules: { ...rules, views, localSpeech: Boolean(speech) } })
    host.policy("attachments", noAttachments)
    if (speech) bindSpeech(host, org, speech)
    const credentials = {}
    const accounts = Object.entries(roles).map(([actor, allowed]) => {
      const kind = actor === "helper" ? "agent" : ["timer", "lobby"].includes(actor) ? "service" : "person"
      const app = actor === "lobby" ? "kiosk" : kind === "person" ? actor === "reviewer" ? "phone" : "desk" : "worker"
      host.account(org, actor, { member: kind === "person" ? actor : "owner", kind, allowed })
      host.install(org, app, { allowed: all })
      return { org, actor, app, actions: allowed, ttl: 8 * 3600_000 }
    })
    for (const account of accounts) credentials[account.actor] = host.issue(account)
    host.account(org, "screen", { kind: "service", member: "owner", allowed: screenActions })
    bindScreen(host, org, "screen", "screen")
    host.bind(org, "territory", "route", route)
    const bridge = use(await deviceBridge(roomIds, file("lights")))
    host.bind(org, "home", "device", connectDevice(bridge))
    const controller = use(createController({
      provider: "west", filename: file("fleet"), devices: sixMacs(), previews: previewPool(),
    }))
    const fleet = use(await serveController(controller))
    await registerFleet(host, org, { approved: ["west"] }, { provider: "west", ...fleet })
    for (const model of models) bindModel(host, org, model.name, { ...use(await fixtureModel()), access: model.access })

    sampleProjection(file("office"))
    const office = use(await serveOffice(file("office")))
    host.bind(org, "reports", "export", input => office.client.call("office.aging@1", input))
    const directory = join(root, "office")
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    try { writeFileSync(join(directory, "handbook.json"), JSON.stringify(handbook), { flag: "wx", mode: 0o600 }) }
    catch (error) { if (error.code !== "EEXIST") throw error }
    const archive = use(await serveArchive({ directory, filename: file("archive"), sources: ["handbook"], accounts: { owner: "librarian", editor: "reader" } }))
    bindArchive(host, org, archive.clients)
    if (rendering) {
      bindScene(host, org, "owner", use(await startBlender()))
      const farm = use(await serveFarm(use(await startBlender()), { filename: file("farm") }))
      bindFarm(host, org, farm.client, "workshop")
    }
    await seed(host, credentials)
    await registry(host, credentials.timer)()
    await host.invoke(credentials.helper, recordingAPI.action, firstRecording, "example-v1")
    const server = use(await listen(host, { port, assets, onError }))
    const worker = use(connect(server.origin, credentials.timer))
    await drainRecordings(worker)
    let stopped = false, timer, cycle
    const next = async () => {
      try { await wakeHome(worker); await drainRecordings(worker) }
      catch (error) { onError(error); if (error.status === 401) return }
      if (!stopped) timer = setTimeout(() => { cycle = next() }, 1000)
    }
    cycle = next()
    stack.defer(async () => { stopped = true; clearTimeout(timer); await cycle })
    const links = Object.fromEntries(["owner", "editor", "reviewer", "lobby"].map(actor => [actor, credentials[actor]]))
    const destinations = ["workbench", "inbox", "fleet", ...(rendering ? ["studio"] : [])].map(binding => ({
      binding, url: server.origin + "/" + (binding === "workbench" ? "" : binding),
    }))
    const mixer = mixAgent ? host.issue({ org, actor: "helper", app: "worker", actions: ["forma.open@1", "forma.adjust@1"] }) : undefined
    return { origin: server.origin, destinations, links, mixer, close: () => stack.disposeAsync() }
  } catch (error) { await stack.disposeAsync(); throw error }
}

export async function runWorkbench(sample) {
  const { values } = parseArgs({ options: {
    port: { type: "string", default: "45837" }, data: { type: "string", default: fileURLToPath(new URL(".data", import.meta.url)) },
    blender: { type: "boolean" }, "mix-agent": { type: "boolean" }, "show-keys": { type: "boolean" },
  } })
  const speech = process.env.OPENWORK_DAYBOOK_SPEECH
  const demo = await startWorkbench({ sample, root: values.data, port: Number(values.port), rendering: values.blender, mixAgent: values["mix-agent"],
    speech: speech ? JSON.parse(speech) : undefined })
  console.log("Workbench is listening at " + demo.origin)
  console.log("For the local OpenWork server, set OPENWORK_MODULE_VIEWS='" + JSON.stringify(demo.destinations) + "'")
  if (process.stdout.isTTY || values["show-keys"]) {
    console.log("Private demo links expire in eight hours. Open each in a separate tab.")
    for (const [actor, key] of Object.entries(demo.links)) console.log(actor + "  " + demo.origin + "/#key=" + key)
    if (demo.mixer) console.log("Private FORMA agent key for the next 15 minutes  " + demo.mixer)
  } else console.log("Run in a terminal for temporary sign-in links.")
  const stop = () => { void demo.close().catch(error => { console.error(error.message); process.exitCode = 1 }) }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
}
if (import.meta.main) await runWorkbench()
