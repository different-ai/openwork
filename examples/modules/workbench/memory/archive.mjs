import { openSync, fstatSync, closeSync, constants, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { createHost, connect, listen, fingerprint } from "../../../../packages/module-host/index.mjs"
import { pack, fields, write, check, id, caption, z, person } from "../contracts.mjs"

const token = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const quote = z.strictObject({ id, text: z.string().trim().min(1).max(220) })
const projection = z.object({
  title: caption, revision: z.int().positive(), readers: z.array(id).max(300), approved: z.array(quote).max(12),
})
export const search = { q: z.string().trim().min(3).max(100) }
export const citation = { source: token, passage: id, revision: z.int().positive(), digest: z.string().length(64) }
export const forget = { source: token, revision: z.int().positive() }
const words = text => text.normalize("NFKC").toLocaleLowerCase("en").match(/[\p{L}\p{N}]+/gu)?.filter(word => word.length >= 2) ?? []

function read(root, source) {
  let fd
  try {
    fd = openSync(join(root, token.parse(source) + ".json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const meta = fstatSync(fd)
    if (!meta.isFile() || meta.size > 262144) return
    const data = projection.parse(JSON.parse(readFileSync(fd, "utf8")))
    if (new Set(data.approved.map(item => item.id)).size !== data.approved.length) return
    return data
  } catch { return undefined }
  finally { if (fd !== undefined) closeSync(fd) }
}

// The index lives beside the files. Every lookup reads the current source ACL and version.
export function privateArchive(directory, approvedSources) {
  const root = realpathSync(directory)
  const sources = z.array(token).max(250).parse(approvedSources)
  const derived = new Map()
  function lookup(ctx, source) {
    if (!sources.includes(source)) return
    const doc = read(root, source)
    const previous = derived.get(source)
    const hash = doc && fingerprint(doc)
    if (previous?.hash !== hash || ctx.get("deleted", source)) derived.delete(source)
    if (!doc || ctx.get("deleted", source) || !doc.readers.includes(ctx.identity.actor)) return
    if (!derived.has(source)) {
      const passages = doc.approved.map(item => ({
        source, title: doc.title, passage: item.id, snippet: item.text, revision: doc.revision,
        digest: fingerprint([source, doc.revision, item.id, item.text]),
      }))
      const index = new Map()
      for (const passage of passages) {
        for (const word of new Set(words(passage.title + " " + passage.snippet))) {
          if (!index.has(word)) index.set(word, [])
          index.get(word).push(passage)
        }
      }
      derived.set(source, { hash, index, passages })
    }
    return derived.get(source)
  }
  const operations = pack("archive", {
    find: fields("Search approved excerpts on this file server", search, (ctx, { q }) => {
      const terms = [...new Set(words(q))]
      check(terms.length && terms.length <= 10, "search_terms", "Use one to ten words.")
      const matches = []
      for (const source of sources) {
        const row = lookup(ctx, source)
        if (!row) continue
        const hits = row.index.get(terms[0]) ?? []
        for (const passage of hits) {
          if (terms.every(term => row.index.get(term)?.includes(passage))) matches.push(passage)
        }
      }
      return matches.slice(0, 4)
    }),
    cite: fields("Recheck one exact citation", citation, (ctx, input) => {
      const row = lookup(ctx, input.source)?.passages.find(item => item.passage === input.passage)
      check(row && row.digest === input.digest && row.revision === input.revision, "citation_unavailable",
        "The citation has changed or is no longer accessible.", 404)
      return row
    }),
    forget: write("Delete a document from memory and block re-indexing", forget, (ctx, { source, revision }) => {
      person(ctx)
      const doc = sources.includes(source) && read(root, source)
      check(doc && doc.readers.includes(ctx.identity.actor) && doc.revision === revision, "source_changed")
      ctx.put("deleted", source, 0, { revision })
      derived.delete(source)
      return { removed: true }
    }),
    health: fields("Check that authorized storage is reachable", {}, ctx => {
      const readable = sources.some(source => lookup(ctx, source))
      return { reachable: true, readable }
    }),
  })
  return { operations, indexSize: () => derived.size }
}

export async function serveArchive({ directory, sources, filename, accounts }) {
  const host = createHost({ filename })
  const archive = privateArchive(directory, sources)
  host.register(archive.operations)
  const org = "office", app = "memory"
  const reads = ["archive.find@1", "archive.cite@1", "archive.health@1"]
  const all = [...reads, "archive.forget@1"]
  host.configure(org, { permitted: all })
  host.install(org, app, { allowed: all })
  const clients = new Map()
  const server = await listen(host)
  for (const [actor, role] of Object.entries(accounts)) {
    const allowed = role === "librarian" ? all : reads
    host.account(org, actor, { kind: "person", member: actor, allowed })
    clients.set(actor, connect(server.origin, host.issue({ org, actor, app, actions: allowed, ttl: 86_400_000 })))
  }
  return {
    clients, indexSize: archive.indexSize,
    async close() {
      for (const client of clients.values()) client.close()
      await server.close()
      host.close()
    },
  }
}
