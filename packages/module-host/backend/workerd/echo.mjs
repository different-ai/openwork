import { parseJSON } from "../wire-json.mjs"

const limit = 1_048_576
const jsonType = /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/
const envelope = ["protocol", "id", "revision", "name", "requestId", "actor", "permissions", "input"]
const identity = ["organizationId", "installationId", "memberId", "actorId", "kind"]

function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function reply(status, value = {}) {
  let body = JSON.stringify(value)
  if (new TextEncoder().encode(body).byteLength > limit) {
    status = 413
    body = "{}"
  }
  return new Response(body, { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } })
}

class TooLarge extends Error {}

async function readJSON(request) {
  const length = request.headers.get("content-length")
  if (length !== null && !/^[0-9]{1,7}$/.test(length)) throw new TypeError()
  if (Number(length) > limit) throw new TooLarge()
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  let size = 0, text = ""
  for await (const chunk of request.body) {
    size += chunk.byteLength
    if (size > limit) throw new TooLarge()
    text += decoder.decode(chunk, { stream: true })
  }
  if (length !== null && size !== Number(length)) throw new TypeError()
  return parseJSON(text + decoder.decode())
}

export default {
  async fetch(request, env) {
    const descriptor = env.DESCRIPTOR
    if (typeof env.TOKEN !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(env.TOKEN) ||
      request.headers.get("authorization") !== "Bearer " + env.TOKEN) return reply(401)
    if (request.url === "https://backend.invalid/v1/describe" && request.method === "GET") return reply(200, descriptor)
    if (request.url !== "https://backend.invalid/v1/invoke" || request.method !== "POST") return reply(404)
    if (!jsonType.test(request.headers.get("content-type")?.trim())) return reply(415)
    let call
    try { call = await readJSON(request) }
    catch (error) { return reply(error instanceof TooLarge ? 413 : 400) }
    if (!exact(call, envelope)) return reply(400)
    const { protocol, id, revision, name, requestId, actor, permissions, input } = call
    if (protocol !== descriptor.protocol || id !== descriptor.id || revision !== descriptor.revision || name !== "echo" ||
      typeof requestId !== "string" || !identifier.test(requestId) ||
      !exact(input, ["text"]) || typeof input.text !== "string") return reply(400)
    const fn = descriptor.functions.find(fn => fn.name === name)
    if (fn?.tool !== true || !Array.isArray(fn.permissions) || fn.permissions.length ||
      !exact(actor, identity) || actor.organizationId !== "org" || actor.installationId !== "install" ||
      actor.memberId !== "member" || actor.actorId !== "agent" || actor.kind !== "agent" ||
      !Array.isArray(permissions) || permissions.length) return reply(403)
    return reply(200, { requestId, result: input.text })
  },
}
