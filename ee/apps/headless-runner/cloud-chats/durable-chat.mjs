import { OpenCodeWorkerd } from "@opencode/sdk/workerd"
import { registerPersistent } from "@openwork/agent-rules/plugins/persistent"
import { agentToolPermission, assertAgentToolPermission, createAgentTools } from "./agent-tools.mjs"
import { createBindingStore } from "./bindings.mjs"
import { channelAccess } from "./channel-access.mjs"
import { assertCloudConnectorPermission, connectorDescriptors } from "./connectors.mjs"
import { chatChangePlugin, createLiveReplies } from "./changes.mjs"
import { createConversationStore } from "./conversations.mjs"
import { durableContextPlugin } from "./durable-context.mjs"
import { createDelegation } from "./delegation.mjs"
import { catalogUnavailable, loadModelCatalog, modelOptions, nativeModel } from "./model.mjs"
import { peerToolsPlugin } from "./peer-tools.mjs"
import { scheduleDrain } from "./queue-alarm.mjs"
import { sharedPlugin, sharedPlugins } from "./plugins/shared.mjs"
import { createRunStore } from "./runs.mjs"
import { createSessionChannels } from "./session-channels.mjs"
import { skillPlugin } from "./skills.mjs"
import { computerPlugin } from "./tools.mjs"

const ownerKey = "cloud-chat:owner"
const interruptedPrefix = "cloud-chat:interrupted:"
const ownerPattern = /^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/
const catalogRetryMs = 15_000
const manifestRetryMs = 60_000
const catalogKey = owner => `cloud-chat:host-models:${owner}`

export function isChatOwner(owner) {
  return typeof owner === "string" && ownerPattern.test(owner)
}

function catalogSnapshot(catalog) {
  return { modelId: catalog.modelId, start: catalog.start, models: catalog.models.map(({ persistent, behaviors, ...model }) => ({ ...model, name: model.name ?? model.id })) }
}

// The running plugin refreshes grants; display metadata and defaults are served by the worker.
function hostModels(catalog) {
  return JSON.stringify(catalog?.models.map(({ providerName, problem, credentialOwner, persistent, behaviors, ...model }) => model))
}

async function saveCatalog(storage, owner, catalog) {
  const snapshot = JSON.stringify(catalog).length < 110_000
    ? catalogSnapshot(catalog)
    : {
        modelId: catalog.modelId,
        models: catalog.models.map(({ id, protocol, gatewayProviderId }) => ({
          id, protocol, ...(gatewayProviderId ? { gatewayProviderId } : {}),
        })),
      }
  if (JSON.stringify(snapshot).length < 110_000) await storage.put(catalogKey(owner), snapshot)
  else await storage.delete(catalogKey(owner))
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

// The durable storage actor owns native session state and its SDK host.
export class DurableChat {
  #ready
  #modelsReady
  #catalogRetry
  #retryCatalogAt = 0
  #manifestRefresh
  #retryManifestAt = 0
  #users = 0
  #locks = new Map()

  constructor(ctx, env, { engineStorage = ctx.storage, settled, agentFetcher, deliverChannelTurn } = {}) {
    this.ctx = ctx
    this.env = env
    this.engineStorage = engineStorage
    this.settled = settled
    this.agentFetcher = agentFetcher
    this.deliverChannelTurn = deliverChannelTurn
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
      this.#retryCatalogAt = Date.now() + catalogRetryMs
      const agentTools = createAgentTools(this.env, resolved, storage, this.agentFetcher)
      this.#retryManifestAt = Date.now() + manifestRetryMs
      let catalogError
      const [catalog, manifest] = await Promise.all([
        loadModelCatalog(this.env, resolved).catch(async cause => {
          catalogError = cause
          if (!cause.retryable) {
            await storage.delete(catalogKey(resolved))
            return null
          }
          // Snapshot IDs describe engine storage, not grants. Den still authorizes inference.
          const saved = await storage.get(catalogKey(resolved))
          return saved ? catalogSnapshot(saved) : null
        }),
        (async () => {
          const fresh = await agentTools?.loadManifest()
          if (!fresh) return agentTools?.loadSnapshot()
          await agentTools.saveSnapshot(fresh)
          return fresh
        })(),
      ])
      if (catalog && !catalogError) await saveCatalog(storage, resolved, catalog)
      if (storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'").toArray().length) {
        const claims = storage.sql.exec("SELECT id FROM session_v2 WHERE time_suspended IS NOT NULL AND parent_id IS NULL").toArray()
        for (const { id } of claims) {
          if (!await runs.isDraining(id) && !await runs.activePersistent(id)) continue
          await storage.put(interruptedPrefix + id, true)
          storage.sql.exec("UPDATE session_v2 SET time_suspended = NULL, resume_attempts = 0 WHERE id = ?", id)
        }
      }
      const cell = { owner: resolved, bindings, conversations, runs, live, catalog, agentTools, manifest,
        catalogError }
      const channels = createSessionChannels({
        storage, owner: resolved,
        authorize: grant => channelAccess(this.env, resolved, grant),
        deliver: turn => this.deliverChannelTurn(cell, turn),
        status: async (sessionId, id) => (await runs.get(sessionId, id))?.status ?? null,
      })
      // The plugin verifies the native user marker before consulting this store.
      cell.channels = channels
      return Object.assign(cell, await this.#startHost(cell, catalog))
    }).then(cell => {
      if (!cell) this.#ready = undefined
      return cell
    }, cause => {
      this.#ready = undefined
      throw cause
    })
    return this.#ready
  }

  async #startHost({ owner, bindings, runs, live, agentTools, manifest, channels }, catalog) {
    const storage = this.ctx.storage
    const agentProvider = manifest?.tools.length ? agentTools.descriptors(manifest) : null
    let toolInventory
    let inventoryReady
    const hasAgentTools = agentProvider ? async () => {
      inventoryReady ??= toolInventory?.().then(tools => tools.some(tool => tool.options?.permission === agentToolPermission))
      try { return await inventoryReady === true } catch { inventoryReady = undefined; return false }
    } : () => false
    const delegation = createDelegation(bindings, {
      storage,
      maxDepth: this.env.OPENWORK_CHAT_DELEGATION_DEPTH,
      maxConcurrent: this.env.OPENWORK_CHAT_DELEGATION_CONCURRENCY,
    })
    const plugins = [computerPlugin(bindings, runs, {
      descriptors: this.env.OPENWORK_CHAT_DEN_URL ? connectorDescriptors(this.env, owner, storage) : [],
      providers: agentProvider ? [agentProvider] : [],
      inventory: agentProvider ? list => { toolInventory = list } : undefined,
      assertApproval: (ctx, request, execution) => (request.action === agentToolPermission
        ? assertAgentToolPermission(ctx, request, execution) : assertCloudConnectorPermission(ctx, request, execution)),
      codeMode: { wasm: globalThis[Symbol.for("openwork.cell.wasm.OPENWORK_CHAT_SCRIPT_VM")], storage },
      delegation,
    }), peerToolsPlugin(channels), chatChangePlugin(this.env, owner, live, this.settled, delegation.rootOf)]
    if (catalog || agentProvider) plugins.push(skillPlugin(this.env, owner, {
      approvalMode: async context => (await delegation.inheritedContext(context.sessionID, context)).approval,
    }), durableContextPlugin())
    plugins.push(...sharedPlugins())
    const { persistent, ...options } = modelOptions(this.env, owner, catalog)
    if (persistent) plugins.push(sharedPlugin({
      id: "openwork-chat-persistent",
      async setup(ctx) {
        let cleanup
        persistent.attach(async () => {
          if (!cleanup) cleanup = await registerPersistent(ctx, persistent)
          else await ctx.model.reload()
        })
        return async () => cleanup?.()
      },
    }))
    const config = { ...options.config, experimental: { subagent_depth: delegation.depthLimit } }
    const host = await OpenCodeWorkerd.create({ ...options, config, storage: this.engineStorage, plugins })
    try {
      await delegation.attachHost(host)
      return { host, delegation, hasAgentTools, persistent }
    } catch (cause) {
      await host.close()
      throw cause
    }
  }

  async #refreshCatalog(cell, inspect, retry) {
    if (cell.catalog === undefined) return
    if (this.#catalogRetry) return this.#catalogRetry
    const due = cell.catalogError && Date.now() >= this.#retryCatalogAt
    if (!due && !retry && !(inspect && cell.catalog)) return
    this.#retryCatalogAt = Date.now() + catalogRetryMs
    this.#catalogRetry = (async () => {
      let catalog
      try {
        catalog = await loadModelCatalog(this.env, cell.owner)
      } catch (cause) {
        // A later outage cannot restore access after Den has withdrawn it.
        if (!cause.retryable) await this.ctx.storage.delete(catalogKey(cell.owner))
        if (!cell.catalogError || cell.catalogError.retryable) cell.catalogError = cause
        return
      }
      if (hostModels(catalog) === hostModels(cell.catalog)) {
        const changed = cell.catalogError || JSON.stringify(cell.catalog) !== JSON.stringify(catalog)
        Object.assign(cell, { catalog, catalogError: undefined })
        if (changed) await saveCatalog(this.ctx.storage, cell.owner, catalog)
        return
      }
      if (this.#users || !await this.#hostIdle(cell).catch(() => false)) return
      await this.ctx.blockConcurrencyWhile(async () => {
        // Inline providers are fixed at boot. Keep the owner's storage, turns,
        // bindings and selected model while replacing the idle host.
        await cell.host.close()
        this.#modelsReady = undefined
        try {
          const engine = await this.#startHost(cell, catalog)
          Object.assign(cell, engine, { catalog, catalogError: undefined })
        } catch {
          cell.catalogError ??= catalogUnavailable()
          Object.assign(cell, await this.#startHost(cell, cell.catalog))
          return
        }
        await saveCatalog(this.ctx.storage, cell.owner, catalog)
      })
    })().finally(() => { this.#catalogRetry = undefined })
    await this.#catalogRetry
  }

  async #hostIdle(cell) {
    if ((await cell.runs.drainSessions()).length) return false
    const storage = this.ctx.storage
    if (storage.sql.exec("SELECT 1 FROM session_v2 WHERE time_suspended IS NOT NULL LIMIT 1").toArray().length) return false
    const active = await cell.host.fetch(new Request("https://chat.invalid/api/session/active"))
    if (!active.ok) {
      await active.body?.cancel()
      return false
    }
    const { data } = await active.json()
    return data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === 0
  }

  async #refreshManifest(cell) {
    if (!cell.agentTools) return
    if (this.#manifestRefresh) return this.#manifestRefresh
    if (this.#catalogRetry || this.#users || Date.now() < this.#retryManifestAt) return
    this.#manifestRefresh = (async () => {
      const idle = await this.#hostIdle(cell).catch(() => false)
      if (!idle) return
      this.#retryManifestAt = Date.now() + manifestRetryMs
      const manifest = await cell.agentTools.loadManifest()
      if (!manifest || manifest.version === cell.manifest?.version) return
      await this.ctx.blockConcurrencyWhile(async () => {
        await cell.host.close()
        this.#modelsReady = undefined
        try {
          const engine = await this.#startHost({ ...cell, manifest }, cell.catalog)
          Object.assign(cell, engine, { manifest })
        } catch {
          Object.assign(cell, await this.#startHost(cell, cell.catalog))
          return
        }
        await cell.agentTools.saveSnapshot(manifest)
      })
    })().finally(() => { this.#manifestRefresh = undefined })
    await this.#manifestRefresh
  }

  async use(owner, run, { inspectModels = false, retryModels = false, creating = false } = {}) {
    if (!isChatOwner(owner)) return run(null)
    const warm = Boolean(this.#ready)
    // A fetch can overlap an alarm that found this cell had never been used.
    const cell = await this.#initialize(owner) ?? await this.#initialize(owner)
    if (cell?.owner !== owner) return run(null)
    while (this.#manifestRefresh) await this.#manifestRefresh
    const checkDefault = creating && cell.catalog?.start && !cell.catalogError
    await this.#refreshCatalog(cell, warm && (inspectModels || checkDefault), warm && retryModels)
    await this.#refreshManifest(cell)
    return this.hold(() => run(cell))
  }

  async hold(run) {
    while (this.#manifestRefresh || this.#catalogRetry) await (this.#manifestRefresh ?? this.#catalogRetry)
    this.#users++
    try { return await run() } finally { this.#users-- }
  }

  async ensureModels({ host, catalog }) {
    if (catalog === null) return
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
