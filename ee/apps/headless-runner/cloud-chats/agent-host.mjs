import { z } from "zod"
import { librarySkillEntry, librarySkillText, librarySkillTooLarge } from "@openwork/agent-rules/plugins/library-skills"
import { callbackHeaders } from "./den-callback.mjs"

const maxResponseBytes = 512 * 1024
const unavailable = "Cloud Library is temporarily unavailable."
const invalid = "Cloud Library returned an invalid response."
const catalogSchema = z.object({ skills: z.array(librarySkillEntry.extend({ title: z.string().optional() })) })

async function boundedJson(response, signal) {
  if (!response.body) throw new Error(invalid)
  const reader = response.body.getReader()
  let complete = false
  try {
    if (Number(response.headers.get("content-length")) > maxResponseBytes) throw new Error(librarySkillTooLarge)
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let text = ""
    let bytes = 0
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxResponseBytes) throw new Error(librarySkillTooLarge)
      text += decoder.decode(value, { stream: true })
    }
    complete = true
    return JSON.parse(text + decoder.decode())
  } catch (error) {
    signal.throwIfAborted()
    throw new Error(error.message === librarySkillTooLarge ? librarySkillTooLarge : invalid)
  } finally {
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function parse(schema, value) {
  const checked = schema.safeParse(value)
  if (!checked.success) throw new Error(invalid)
  return checked.data
}

export function cloudAgentHost(env, owner, { fetcher = globalThis.fetch } = {}) {
  const headers = callbackHeaders(env, owner)

  async function request(body, signal) {
    signal.throwIfAborted()
    if (!headers) throw new Error(unavailable)
    const endpoint = new URL("/v1/internal/cloud-chats/skills", env.OPENWORK_CHAT_DEN_URL).href
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    const response = await fetcher(endpoint, {
      method: "POST", redirect: "manual", signal: requestSignal,
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (!response || !response.ok || response.redirected || requestSignal.aborted) {
      void response?.body?.cancel().catch(() => {})
      signal.throwIfAborted()
      if (!requestSignal.aborted && response?.status === 404 && body.action === "get") return undefined
      throw new Error(unavailable)
    }
    return boundedJson(response, requestSignal)
  }

  return {
    async listSkills({ query }, signal) {
      return parse(catalogSchema, await request({ action: "list", ...(query ? { query } : {}) }, signal)).skills
    },
    async readSkill({ name, file }, signal) {
      const result = await request({ action: "get", name, ...(file === undefined ? {} : { file }) }, signal)
      return result === undefined ? null : parse(librarySkillText, result)
    },
  }
}
