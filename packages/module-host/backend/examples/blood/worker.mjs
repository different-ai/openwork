// The build injects the descriptor after hashing the Wasm and the adapter.
import { validated } from "../../contract.mjs"
import { parseJSON } from "../../wire-json.mjs"
import { DurableObject } from "cloudflare:workers"
const encode = new TextEncoder()
const limit = 1048576
const fail = (status, code) => Response.json({ error: code }, { status })
const validId = (id) => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/.test(id)
const exact = (obj, keys) =>
  obj !== null &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((k) => Object.hasOwn(obj, k))
function authorized(call, fn) {
  const a = call?.actor
  return (
    fn &&
    call.protocol === descriptor.protocol &&
    call.id === descriptor.id &&
    call.revision === descriptor.revision &&
    a &&
    [a.memberId, a.actorId, a.organizationId, a.installationId].every(validId) &&
    (a.kind === "person" ? a.actorId === a.memberId : a.kind === "agent" && a.actorId !== a.memberId && fn.tool) &&
    Array.isArray(call.permissions) &&
    fn.permissions.length === call.permissions.length &&
    fn.permissions.every((p) => call.permissions.includes(p))
  )
}
function blood(message) {
  const input = encode.encode(JSON.stringify(message))
  if (input.length > 2 * limit) return { op: "error", code: "too_large" }
  // Fresh memory per step. workerd supplies the precompiled module via OpenWork cell-host.
  const wasm = globalThis[Symbol.for("openwork.cell.wasm.MEETINGS")]
  const e = new WebAssembly.Instance(wasm).exports
  e.__wasm_call_ctors()
  const src = e.blood_alloc(input.length, 16) >>> 0
  const dst = e.blood_alloc(3 * limit, 16) >>> 0
  if (!src || !dst) throw Error("allocation")
  new Uint8Array(e.memory.buffer, src, input.length).set(input)
  const n = e.invoke(src, input.length, dst, 3 * limit) >>> 0
  if (!n || n > 3 * limit) throw Error("output")
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(new Uint8Array(e.memory.buffer, dst, n)),
  )
}
export default {
  async fetch(request, env) {
    if (
      typeof env.TOKEN !== "string" ||
      !env.TOKEN ||
      request.headers.get("authorization") !== "Bearer " + env.TOKEN
    )
      return fail(401, "unauthorized")
    const { pathname: path, search } = new URL(request.url)
    if (search) return fail(404, "unknown")
    if (path === "/v1/describe" && request.method === "GET") return Response.json(descriptor)
    if (path !== "/v1/invoke" || request.method !== "POST") return fail(404, "unknown")
    if (
      !/^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i.test(
        request.headers.get("content-type")?.trim(),
      )
    )
      return fail(415, "content_type")
    if (Number(request.headers.get("content-length")) > limit) return fail(413, "size")
    let call
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      let bytes = 0,
        text = ""
      for await (const chunk of request.body) {
        bytes += chunk.byteLength
        if (bytes > limit) return fail(413, "size")
        text += decoder.decode(chunk, { stream: true })
      }
      call = parseJSON(text + decoder.decode())
    } catch {
      return fail(400, "invalid_json")
    }
    if (
      !exact(call, ["protocol", "id", "revision", "name", "input", "actor", "permissions", "requestId"]) ||
      !exact(call.actor, ["organizationId", "memberId", "installationId", "actorId", "kind"]) ||
      !validId(call.requestId)
    )
      return fail(400, "envelope")
    const fn = descriptor.functions.find((f) => f.name === call?.name)
    if (!authorized(call, fn)) return fail(403, "denied")
    try {
      validated(fn.input, call.input)
    } catch {
      return fail(400, "input")
    }
    const { organizationId, installationId, memberId } = call.actor
    const book = env.BOOKS.idFromName(JSON.stringify([organizationId, installationId, memberId]))
    return env.BOOKS.get(book).fetch("https://book.invalid/", { method: "POST", body: JSON.stringify(call) })
  },
}
export class Book extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, revision INTEGER, body TEXT, markdown TEXT)",
    )
    this.sql.exec("CREATE TABLE IF NOT EXISTS receipts(k TEXT PRIMARY KEY, fingerprint TEXT, result TEXT)")
  }
  async fetch(request) {
    const { actor, name, input, requestId, revision } = await request.json()
    const fn = descriptor.functions.find((f) => f.name === name)
    const reply = (result) => {
      try {
        validated(fn.output, result, true)
      } catch {
        return fail(502, "invalid_result")
      }
      const json = JSON.stringify({ requestId, result })
      if (encode.encode(json).length > limit) return fail(413, "too_large")
      return new Response(json, { headers: { "content-type": "application/json", "cache-control": "no-store" } })
    }
    const job = {
      name,
      input,
      owner: { organization: actor.organizationId, member: actor.memberId, app: actor.installationId },
    }
    let cmd = blood(job)
    const read = (r) => ({ meeting: JSON.parse(r.body), revision: r.revision })
    if (cmd.op === "read" && name === "getMeeting") {
      const [row] = this.sql.exec("SELECT revision,body FROM records WHERE id=?", cmd.id).toArray()
      if (!row) return fail(404, "missing")
      cmd = blood({ ...job, row: read(row) })
    } else if (cmd.op === "list" && (name === "listMeetings" || name === "searchMeetings")) {
      const rows = []
      let bytes = 0
      for (const row of this.sql.exec(
        "SELECT revision,body FROM records WHERE id>? ORDER BY id LIMIT 50",
        cmd.after,
      )) {
        bytes += encode.encode(row.body).length
        if (bytes > limit) return fail(413, "page_too_large")
        rows.push(read(row))
      }
      cmd = blood({ ...job, rows })
    }
    switch (cmd.op) {
      case "return":
        return reply(cmd.result)
      case "error":
        return fail(cmd.code === "stale_revision" ? 409 : 400, cmd.code)
      case "export": {
        if (name !== "exportMeeting") break
        const [row] = this.sql.exec("SELECT revision,markdown AS text FROM records WHERE id=?", cmd.id).toArray()
        return row ? reply(row) : fail(404, "missing")
      }
      case "commit": {
        if (name !== "saveMeeting" || actor.kind !== "person") break
        const key = JSON.stringify([actor.actorId, revision, name, requestId])
        const canonical = JSON.stringify([cmd.meeting, cmd.expected])
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(canonical))),
        ).join(".")
        return this.ctx.storage.transactionSync(() => {
          const [receipt] = this.sql.exec("SELECT * FROM receipts WHERE k=?", key).toArray()
          if (receipt)
            return receipt.fingerprint === hash ? reply(JSON.parse(receipt.result)) : fail(409, "request_reused")
          const id = cmd.meeting.id
          const [prev] = this.sql.exec("SELECT revision FROM records WHERE id=?", id).toArray()
          if ((prev?.revision ?? 0) !== cmd.expected) return fail(409, "stale_revision")
          const result = { id, revision: cmd.expected + 1 }
          this.sql.exec(
            "INSERT OR REPLACE INTO records VALUES(?,?,?,?)",
            id,
            result.revision,
            JSON.stringify(cmd.meeting),
            cmd.markdown,
          )
          this.sql.exec("INSERT INTO receipts VALUES(?,?,?)", key, hash, JSON.stringify(result))
          return reply(result)
        })
      }
      case "generate": {
        if (!fn.permissions.includes("models.generate") || actor.kind !== "person") break
        // Test binding only. No provider key, runtime-configurable user URL or cloud traffic.
        if (!this.env.MODEL_PORT || !this.env.MODEL_TOKEN) return fail(503, "model_disabled")
        const res = await fetch("http://127.0.0.1:" + this.env.MODEL_PORT + "/generate", {
          method: "POST",
          redirect: "manual",
          headers: { authorization: "Bearer " + this.env.MODEL_TOKEN },
          body: JSON.stringify({ prompt: cmd.prompt, requestId }),
          signal: AbortSignal.timeout(60000),
        })
        if (!res.ok) return fail(502, "model_failed")
        return reply((await res.json()).text)
      }
    }
    return fail(500, "unknown_command")
  }
}
