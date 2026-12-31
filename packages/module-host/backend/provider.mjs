import { run } from "../source/scope.mjs"
import { workspaceContext } from "./workspace.mjs"
import { timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { parseDescriptor, validated } from "./contract.mjs"
import { parseJSON } from "./wire-json.mjs"

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$/)
const slug = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const pin = z.strictObject({ id: slug, revision: z.int().positive(), digest: hash })
const member = z.strictObject({ organizationId: id, memberId: id })
const actor = member.extend({ kind: z.literal("person") })
const record = z.record(z.string(), z.unknown())
const channel = z.strictObject({
  protocol: z.literal("openwork.channel.v1"), provider: pin, consumer: pin, actor, channel: slug,
  lease: hash, mode: z.enum(["watch", "control"]),
  operation: z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("open") }), z.strictObject({ op: z.literal("next") }),
    z.strictObject({ op: z.literal("close") }),
    z.strictObject({ op: z.literal("send"), input: record, sequence: z.int().positive() }),
  ]),
})
const machine = z.strictObject({
  protocol: z.literal("openwork.machine.v1"), provider: pin, machine: slug, requestId: z.uuidv4(),
  actor: member.extend({ kind: z.literal("agent") }),
  operation: z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("execute"), call: z.strictObject({
      tool: z.enum(["shell", "read", "write", "edit", "glob", "grep"]), input: record,
    }) }),
    z.strictObject({ op: z.literal("file"), path: z.string() }),
  ]),
})
const maxBytes = 1_048_576
function requireAccess(ok) {
  if (!ok) throw new Error("Unavailable.")
}

async function body(request) {
  requireAccess(request.headers.get("content-type")?.split(";")[0] === "application/json")
  const reader = request.body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0, text = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return parseJSON(text + decoder.decode())
      size += value.byteLength
      requireAccess(size <= maxBytes)
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

const headers = { "Cache-Control": "private, no-store" }
function binary(bytes) {
  requireAccess(bytes instanceof Uint8Array && bytes.length <= maxBytes && bytes.length)
  return new Response(bytes, { headers: { ...headers, "Content-Type": "application/octet-stream" } })
}
const json = data => Response.json(data, { headers })
const ack = () => json({ ok: true })

// A single provider instance owns a lease. Route by lease key or use an
// equivalent single-writer store if running multiple provider replicas.
export function createProvider({ token, organizationId, descriptor: raw, functions = {}, channels = {}, machines = {}, maxLeases = 32, allowAgentTools = false }) {
  const descriptor = parseDescriptor(raw)
  id.parse(organizationId)
  requireAccess(typeof token === "string" && /^[A-Za-z0-9._~+/-]+=*$/.test(token))
  requireAccess(Number.isSafeInteger(maxLeases) && maxLeases > 0 && maxLeases <= 1024)
  const expected = new TextEncoder().encode("Bearer " + token)
  const lifetime = new AbortController()
  const leases = new Map()

  function dispose(entry) {
    if (leases.get(entry.key) !== entry) return
    leases.delete(entry.key)
    clearTimeout(entry.timer)
    entry.lifetime.abort()
  }
  function renew(entry) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => dispose(entry), 30_000)
    entry.timer.unref?.()
  }

  async function stream(call, signal) {
    const { lease, operation, ...context } = channel.parse(call)
    const { actor, provider, consumer, channel: name, mode } = context
    requireAccess(actor.organizationId === organizationId && provider.id === descriptor.id && provider.id !== consumer.id)
    requireAccess(Object.hasOwn(channels, name))
    const open = channels[name]
    const scope = JSON.stringify(context)
    if (operation.op === "open") {
      requireAccess(!leases.has(lease) && leases.size < maxLeases)
      const entry = { key: lease, scope, sequence: 0, lifetime: new AbortController() }
      leases.set(lease, entry)
      renew(entry)
      try {
        entry.view = await open({ actor, provider, consumer, mode, signal: entry.lifetime.signal })
        signal.throwIfAborted()
        requireAccess(!entry.lifetime.signal.aborted && typeof entry.view?.next === "function"
          && (mode === "watch" || typeof entry.view.send === "function"))
        return ack()
      } catch (error) {
        dispose(entry)
        throw error
      }
    }
    const entry = leases.get(lease)
    requireAccess(entry?.scope === scope && entry.view)
    if (operation.op === "close") {
      dispose(entry)
      return ack()
    }
    const writing = operation.op === "send"
    const lock = writing ? "writing" : "reading"
    requireAccess(!entry[lock])
    if (writing) requireAccess(mode === "control" && operation.sequence === entry.sequence + 1)
    entry[lock] = true
    renew(entry)
    try {
      const active = AbortSignal.any([entry.lifetime.signal, signal])
      if (writing) entry.sequence++
      const value = writing ? await entry.view.send(operation.input, active) : await entry.view.next(active)
      active.throwIfAborted()
      return writing ? ack() : binary(value)
    } catch (error) {
      dispose(entry)
      throw error
    } finally {
      entry[lock] = false
    }
  }

  async function handle(request) {
    lifetime.signal.throwIfAborted()
    const received = new TextEncoder().encode(request.headers.get("authorization") ?? "")
    requireAccess(received.length === expected.length && timingSafeEqual(received, expected))
    const { pathname } = new URL(request.url)
    if (pathname === "/v1/describe" && request.method === "GET") return json(descriptor)
    requireAccess(request.method === "POST")
    const data = await body(request)
    const signal = AbortSignal.any([lifetime.signal, request.signal, AbortSignal.timeout(18_000)])
    signal.throwIfAborted()
    if (pathname === "/v1/channel") return stream(data, signal)
    if (pathname === "/v1/machine") {
      const call = machine.parse(data)
      requireAccess(call.actor.organizationId === organizationId && call.provider.id === descriptor.id
        && Object.hasOwn(machines, call.machine))
      const result = await machines[call.machine]({ ...call, signal })
      signal.throwIfAborted()
      return call.operation.op === "file" ? binary(result) : json(result)
    }
    requireAccess(pathname === "/v1/invoke" && data.protocol === descriptor.protocol &&
      data.id === descriptor.id && data.revision === descriptor.revision && id.safeParse(data.requestId).success)
    const { actor, name, requestId } = data
    const personActor = actor?.kind === "person" && actor.actorId === actor.memberId
    const agentActor = allowAgentTools && actor?.kind === "agent" && actor.actorId !== actor.memberId && id.safeParse(actor.actorId).success
    requireAccess((personActor || agentActor) && actor.installationId === descriptor.id &&
      id.safeParse(actor.memberId).success && actor.organizationId === organizationId)
    const fn = descriptor.functions.find(item => item.name === name)
    requireAccess(fn && (!agentActor || fn.tool === true) && Object.hasOwn(functions, name) &&
      JSON.stringify(data.permissions) === JSON.stringify(fn.permissions))
    const context = workspaceContext(data.workspace, signal)
    const invoke = () => functions[name](validated(fn.input, data.input), {
      actor, requestId, signal, workspace: context.workspace,
    })
    try {
      const result = await run({ workspace: context.workspace }, invoke)
      signal.throwIfAborted()
      const mutation = context.close()
      return json({ requestId, result: validated(fn.output, result, true), ...(mutation && { mutation }) })
    } finally {
      context.close()
    }
  }

  return {
    async fetch(request) {
      try { return await handle(request) }
      catch { return Response.json({ error: "unavailable" }, { status: 403, headers }) }
    },
    close() {
      lifetime.abort()
      for (const entry of leases.values()) dispose(entry)
    },
  }
}
