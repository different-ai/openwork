import { Fault } from "../../../../packages/module-host/index.mjs"
import { pack, provide, check } from "../contracts.mjs"
import { search, citation, forget } from "./archive.mjs"
import { files } from "../assets.mjs"

const proxy = (title, schema, method) => provide(title, schema, (ctx, input) =>
  ctx.invoke("archive", { method, input }), { cache: false })

export const memory = pack("memory", {
  find: proxy("Find approved excerpts in company memory", search, "find"),
  cite: proxy("Verify a citation against the original", citation, "cite"),
  forget: proxy("Remove from company memory", forget, "forget"),
  health: proxy("Check archive availability", {}, "health"),
})
export function bindArchive(host, org, clients) {
  host.bind(org, "memory", "archive", async ({ method, input }, actor) => {
    const client = clients.get(actor.actor)
    check(client && actor.kind === "person", "no_mapping")
    try { return await client.call("archive." + method + "@1", input, { request: actor.request, signal: actor.signal }) }
    catch (reason) {
      if (reason.status === 404) throw new Fault(404, "citation_unavailable", "The citation is no longer available.")
      if (reason.status === 403) throw new Fault(403, "archive_denied", "Access denied by the archive.")
      throw new Fault(503, "archive_offline", "The archive could not complete your request.")
    }
  }, { readOnly: ({ method }) => ["find", "cite", "health"].includes(method) })
}
export function memoryAssets() {
  return files({
    "/memory": "web/memory.html", "/memory.mjs": "web/memory.mjs", "/memory.css": "web/memory.css",
    "/client.mjs": "../../../packages/module-host/client.mjs", "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
