import { OpenCodeWorkerd } from "@opencode/sdk/workerd"
import { createBindingStore } from "./bindings.mjs"
import { assertCloudConnectorPermission, connectorDescriptors } from "./connectors.mjs"
import { chatChangePlugin, createLiveReplies } from "./changes.mjs"
import { createConversationStore } from "./conversations.mjs"
import { durableContextPlugin } from "./durable-context.mjs"
import { createDelegation } from "./delegation.mjs"
import { loadModelCatalog, modelOptions, nativeModel } from "./model.mjs"
import { scheduleDrain } from "./queue-alarm.mjs"
import { createRunStore } from "./runs.mjs"
import { skillPlugin } from "./skills.mjs"
import { computerPlugin } from "./tools.mjs"

const ownerKey = "cloud-chat:owner"
const interruptedPrefix = "cloud-chat:interrupted:"
const ownerPattern = /^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/

export function isChatOwner(owner) {
  return typeof owner === "string" && ownerPattern.test(owner)
}

async function hostCatalog(storage, env, owner) {
  if (env.OPENWORK_CHAT_CATALOG !== "1") return undefined
  const key = `cloud-chat:host-models:${owner}`
  let catalog
  try {
    catalog = await loadModelCatalog(env, owner)
  } catch (cause) {
    // History must survive an unavailable catalog. These IDs describe the engine's
    // storage, not grants: Den checks current access on every inference request.
    const saved = await storage.get(key)
    if (!saved) throw cause
    return { modelId: saved.modelId, models: saved.models.map(model => ({ ...model, name: model.name ?? model.id })) }
  }
  if (catalog) {
    const snapshot = JSON.stringify(catalog).length < 110_000
      ? catalog
      : { modelId: catalog.modelId, models: catalog.models.map(({ id, protocol }) => ({ id, protocol })) }
    if (JSON.stringify(snapshot).length < 110_000) await storage.put(key, snapshot)
  }
  return catalog
}

async function waitForModel(host, model) {
  const controller = new AbortController()
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const cause = new Error("Cloud chat models are not ready.")
      controller.abort(cause)
      reject(cause)
    }, 8_000)
  })
  const probe = async () => {
    while (!controller.signal.aborted) {
      const response = await host.fetch(new Request("https://chat.invalid/api/model", { signal: controller.signal }))
      if (response.ok) {
        const { data } = await response.json()
        if (Array.isArray(data) && data.some(item =>
          item?.enabled === true && item.id === model.id && item.providerID === model.providerID)) return
      } else {
        await response.body?.cancel()
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  try {
    await Promise.race([probe(), deadline])
  } finally {
    clearTimeout(timer)
  }
}

// Retain exactly one SDK host per durable storage actor. HTTP frontends do not
// own native session state or start a new SDK instance for individual requests.
export class DurableChat {
  #ready
  #modelsReady
  #locks = new Map()

  constructor(ctx, env, { engineStorage = ctx.storage, settled } = {}) {
    this.ctx = ctx
    this.env = env
    this.engineStorage = engineStorage
    this.settled = settled
  }

  #initialize(owner) {
    this.#ready ??= this.ctx.blockConcurrencyWhile(async () => {
      const storage = this.ctx.storage
      const stored = await storage.get(ownerKey)
      if (stored !== undefined && !isChatOwner(stored)) throw new Error("Invalid stored chat owner")
      const resolved = stored ?? owner
      if (!resolved) return null
      if (stored === undefined) await storage.put(ownerKey, resolved)
      const bindings = createBindingStore(this.ctx, this.env, resolved)
      const conversations = createConversationStore(storage, resolved)
      const runs = createRunStore(storage, resolved, scheduleDrain)
      const live = createLiveReplies()
      const catalog = await hostCatalog(storage, this.env, resolved)
      const delegation = createDelegation(bindings, {
        storage,
        maxDepth: this.env.OPENWORK_CHAT_DELEGATION_DEPTH,
        maxConcurrent: this.env.OPENWORK_CHAT_DELEGATION_CONCURRENCY,
      })
      const plugins = [computerPlugin(bindings, runs, {
        descriptors: this.env.OPENWORK_CHAT_DEN_URL ? connectorDescriptors(this.env, resolved, storage) : [],
        assertApproval: assertCloudConnectorPermission,
        codeMode: { wasm: globalThis[Symbol.for("openwork.cell.wasm.OPENWORK_CHAT_SCRIPT_VM")], storage },
        delegation,
      })]
      plugins.push(chatChangePlugin(this.env, resolved, live, this.settled, delegation.rootOf))
      if (catalog) plugins.push(skillPlugin(this.env, resolved), durableContextPlugin())
      if (storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'").toArray().length) {
        const claims = storage.sql.exec("SELECT id FROM session_v2 WHERE time_suspended IS NOT NULL AND parent_id IS NULL").toArray()
        for (const { id } of claims) {
          if (!await runs.isDraining(id)) continue
          await storage.put(interruptedPrefix + id, true)
          storage.sql.exec("UPDATE session_v2 SET time_suspended = NULL, resume_attempts = 0 WHERE id = ?", id)
        }
      }
      const options = modelOptions(this.env, resolved, catalog)
      const config = { ...options.config, experimental: { subagent_depth: delegation.depthLimit } }
      const host = await OpenCodeWorkerd.create({ ...options, config, storage: this.engineStorage, plugins })
      await delegation.attachHost(host)
      return { owner: resolved, bindings, conversations, runs, host, catalog, live, delegation }
    }).then(cell => {
      if (!cell) this.#ready = undefined
      return cell
    }, cause => {
      this.#ready = undefined
      throw cause
    })
    return this.#ready
  }

  async get(owner) {
    if (!isChatOwner(owner)) return null
    // A fetch can overlap an alarm that found this cell had never been used.
    const cell = await this.#initialize(owner) ?? await this.#initialize(owner)
    return cell?.owner === owner ? cell : null
  }

  async ensureModels({ host, catalog }) {
    if (!catalog) return
    // The native list is a snapshot and can precede provider settlement. If the
    // wait fails, retry the readiness check, never re-create the durable host.
    this.#modelsReady ??= waitForModel(host, nativeModel(this.env, catalog)).catch(cause => {
      this.#modelsReady = undefined
      throw cause
    })
    await this.#modelsReady
  }

  async serialize(sessionId, run) {
    const previous = this.#locks.get(sessionId)
    let release
    const current = new Promise(resolve => { release = resolve })
    this.#locks.set(sessionId, current)
    try {
      await previous
      return await run()
    } finally {
      release()
      if (this.#locks.get(sessionId) === current) this.#locks.delete(sessionId)
    }
  }

  hasExecutionClaim(sessionId) {
    return this.ctx.storage.sql.exec(
      "SELECT id FROM session_v2 WHERE id = ? AND time_suspended IS NOT NULL", sessionId,
    ).toArray().length > 0
  }

  interrupted(sessionId) {
    return this.ctx.storage.get(interruptedPrefix + sessionId)
  }

  clearInterrupted(sessionId) {
    return this.ctx.storage.delete(interruptedPrefix + sessionId)
  }

  reopen() {
    return this.#initialize()
  }
}
