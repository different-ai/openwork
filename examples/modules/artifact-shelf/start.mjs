import { readFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { createHost, listen, connect } from "../../../packages/module-host/index.mjs"
import { shelf, reader, bindRecipient } from "./operations.mjs"

const sample = {
  title: "Site visit notes",
  body: "North entrance\n\nThe placement works in morning light. Keep the centre aisle clear and leave room for the welcome desk.\n\nNext visit\n\nBring the oak and birch samples to compare them beside the window.",
}
const members = ["shelf.create@1", "shelf.list@1", "shelf.open@1", "shelf.edit@1", "shelf.share@1"]
const bridge = ["shelf.read-shared@1"]
const guests = ["reader.open@1"]

function assets(view) {
  const file = (path, type) => ({ body: readFileSync(new URL(path, import.meta.url)), type: type + "; charset=utf-8" })
  return new Map([
    ["/", file(view + ".html", "text/html")],
    ["/view.mjs", file(view + ".mjs", "text/javascript")],
    ["/style.css", file("style.css", "text/css")],
    ["/access.mjs", file("access.mjs", "text/javascript")],
    ["/client.mjs", file("../../../packages/module-host/client.mjs", "text/javascript")],
  ])
}

function issue(host, org, actor, app, actions, kind = "person") {
  host.account(org, actor, { member: kind === "person" ? actor : "owner", kind, allowed: actions })
  host.install(org, app, { allowed: actions })
  return host.issue({ org, actor, app, actions, ttl: 8 * 3600_000 })
}

export function demoAccount(identity) {
  if (identity.actor === "visitor") return { email: "visitor@example.invalid", verified: true }
  if (identity.actor === "other") return { email: "other@example.invalid", verified: true }
}

export async function startShelf({ root, port = 0, clock = Date.now, identify = demoAccount, seed = true }) {
  if (!reader.operations.every(op => op.cache === false)) {
    throw new Error("The guest reader requires an operation host that supports uncached provider reads.")
  }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const stack = new AsyncDisposableStack()
  const keep = service => { stack.defer(() => service.close()); return service }
  try {
    const host = keep(createHost({ filename: join(root, "shelf.sqlite"), clock }))
    host.register(shelf)
    host.configure("studio", { permitted: [...members, ...bridge] })
    const owner = issue(host, "studio", "owner", "desk", members)
    const agent = issue(host, "studio", "assistant", "worker", ["shelf.create@1"], "agent")
    const relay = issue(host, "studio", "relay", "bridge", bridge, "service")
    if (seed) await host.invoke(agent, "shelf.create@1", sample, "sample-v1")
    const site = keep(await listen(host, { port, assets: assets("desk") }))
    const service = keep(connect(site.origin, relay))

    const portal = keep(createHost({ clock }))
    portal.register(reader)
    portal.configure("guests", { permitted: guests })
    const visitor = issue(portal, "guests", "visitor", "portal", guests)
    const other = issue(portal, "guests", "other", "portal", guests)
    bindRecipient(portal, "guests", service, identify)
    const guest = keep(await listen(portal, { assets: assets("guest") }))
    return { origin: site.origin, guest: guest.origin, keys: { owner, agent, visitor, other }, close: () => stack.disposeAsync() }
  } catch (error) { await stack.disposeAsync(); throw error }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    port: { type: "string", default: "0" }, "show-keys": { type: "boolean" }, agent: { type: "boolean" },
    data: { type: "string", default: fileURLToPath(new URL(".data", import.meta.url)) },
  } })
  const app = await startShelf({ root: values.data, port: Number(values.port) })
  console.log("Artifact shelf at " + app.origin)
  console.log("For the OpenWork server, set OPENWORK_MODULE_VIEWS='" + JSON.stringify([{ binding: "shelf", url: app.origin + "/" }]) + "'")
  if (process.stdout.isTTY || values["show-keys"]) {
    console.log("Private sample links expire in eight hours. Use separate tabs.")
    console.log("owner  " + app.origin + "/#key=" + app.keys.owner)
    console.log("visitor  " + app.guest + "/#key=" + app.keys.visitor)
    console.log("other  " + app.guest + "/#key=" + app.keys.other)
    if (values.agent) console.log("Create-only agent key  " + app.keys.agent)
  } else console.log("Run in a terminal for private sign-in links.")
  const stop = () => { void app.close().catch(error => { console.error(error.message); process.exitCode = 1 }) }
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
}
