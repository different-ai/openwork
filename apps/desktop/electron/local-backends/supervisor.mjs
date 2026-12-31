import { spawn } from "node:child_process"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isLocalBackend, verifyExtensionRelease } from "@openwork/types/extensions"
import { remoteBackend, reviewDescriptor } from "@openwork/module-host/backend"
import { createLocalBackendAgentMcp } from "./agent-mcp.mjs"
import { serveLocalBackend } from "./broker.mjs"
import { createLocalBackendGrantStore } from "./grants.mjs"

const defaultRunnerPath = fileURLToPath(new URL("./runner.mjs", import.meta.url))
const MAX_RESTARTS = 3
const RESTART_WINDOW_MS = 60_000
const START_TIMEOUT_MS = 10_000

function safeContainsToken(data, token) {
  if (!token) return true
  if (data instanceof Uint8Array) return !Buffer.from(data).includes(token)
  const serialized = JSON.stringify(data)
  return typeof serialized !== "string" || !serialized.includes(token)
}

function runtimeKey(organizationId, memberId, providerId, digest) {
  return JSON.stringify([organizationId, memberId, providerId, digest])
}

export function createLocalBackendSupervisor({
  directory,
  execPath = process.execPath,
  runnerPath = defaultRunnerPath,
  mcpEnabled = true,
  platform = process.platform,
}) {
  const grants = createLocalBackendGrantStore({ filePath: join(directory, "local-extension-grants.json") })
  const instances = new Map()
  const releases = new Map()
  const reservations = new Map()
  const activePorts = new Map()
  let session = null
  let mcpServer = null
  let mcpStarting = null
  let disposed = false

  function isAssigned(organizationId, memberId, providerId, digest, revision) {
    if (!session || session.organizationId !== organizationId || session.memberId !== memberId) return false
    const pin = session.pins.get(providerId)
    if (!pin || pin.digest !== digest) return false
    if (revision !== undefined && pin.revision !== revision) return false
    return true
  }

  function closePortsFor(key) {
    const set = activePorts.get(key)
    if (!set) return
    activePorts.delete(key)
    for (const close of set) {
      try { close() } catch {}
    }
  }

  function stopInstance(key, reason = "stopped") {
    closePortsFor(key)
    const entry = instances.get(key)
    if (!entry) return
    instances.delete(key)
    entry.stopping = true
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer)
      entry.restartTimer = null
    }
    entry.lifetime.abort()
    entry.state = reason
    if (entry.child && !entry.child.killed) {
      try { entry.child.stdin?.end() } catch {}
      try { entry.child.kill("SIGTERM") } catch {}
      const child = entry.child
      setTimeout(() => {
        if (!child.killed && child.exitCode === null) {
          try { child.kill("SIGKILL") } catch {}
        }
      }, 2_000).unref()
    }
  }

  function reserveFor(key, requestId) {
    let set = reservations.get(key)
    if (!set) {
      set = new Set()
      reservations.set(key, set)
    }
    if (set.has(requestId)) return false
    if (set.size > 4096) set.clear()
    set.add(requestId)
    return true
  }

  async function spawnChild(entry) {
    const { organizationId, memberId, provider, release, descriptor, descriptorDigest } = entry
    const local = release.backend.local
    const actualSha = createHash("sha256").update(local.code, "utf8").digest("hex")
    if (actualSha !== local.sha256) throw new Error("Local backend bytes failed verification.")
    const root = join(directory, "local-extension-backends", provider.id, provider.digest)
    const entryFile = join(root, "entry.mjs")
    const dataDir = join(directory, "local-extension-data", provider.id)
    mkdirSync(root, { recursive: true, mode: 0o700 })
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(entryFile, local.code, { mode: 0o600 })

    const token = randomBytes(32).toString("base64url")
    const child = spawn(execPath, [runnerPath], {
      cwd: dataDir,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    })
    entry.child = child
    entry.token = token
    entry.state = "starting"

    let stderr = ""
    child.stderr?.on("data", chunk => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8")
    })

    const ready = await new Promise((resolve, reject) => {
      let stdout = ""
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill("SIGKILL") } catch {}
        reject(new Error("Local backend timed out starting."))
      }, START_TIMEOUT_MS)
      timer.unref?.()

      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.stdout?.off("data", onStdout)
        child.off("exit", onExit)
        child.off("error", onError)
        if (error) reject(error)
        else resolve(value)
      }

      const onStdout = chunk => {
        stdout += chunk.toString("utf8")
        const newline = stdout.indexOf("\n")
        if (newline === -1) return
        try {
          const line = JSON.parse(stdout.slice(0, newline))
          if (line?.ready === true && typeof line.origin === "string" && /^http:\/\/127\.0\.0\.1:\d+$/.test(line.origin)) {
            finish(null, line.origin)
          } else {
            finish(new Error("Local backend returned invalid ready handshake."))
          }
        } catch {
          finish(new Error("Local backend returned malformed handshake."))
        }
      }
      const onExit = code => finish(new Error(stderr.trim() || `Local backend exited (${code ?? "signal"}).`))
      const onError = error => finish(error)
      child.stdout?.on("data", onStdout)
      child.once("exit", onExit)
      child.once("error", onError)

      const boot = JSON.stringify({
        token,
        organizationId,
        memberId,
        provider,
        descriptor,
        dataDir,
        programs: local.programs ?? [],
        entryFile,
        allowAgentTools: Boolean(local.agentTools?.length),
      })
      child.stdin?.write(boot + "\n")
    })

    const service = remoteBackend({ origin: ready, token })
    const actual = reviewDescriptor(await service.describe({ signal: AbortSignal.timeout(5_000) }))
    if (actual.digest !== descriptorDigest) {
      try { child.kill("SIGKILL") } catch {}
      throw new Error("Local backend descriptor mismatch.")
    }

    entry.origin = ready
    entry.service = service
    entry.state = "running"
    entry.lastError = null

    child.once("exit", code => {
      if (entry.stopping || instances.get(entry.key) !== entry) return
      entry.child = null
      entry.service = null
      entry.origin = null
      closePortsFor(entry.key)
      const now = Date.now()
      entry.restartTimes = entry.restartTimes.filter(ts => now - ts < RESTART_WINDOW_MS)
      const canRestart = !disposed && entry.restartTimes.length < MAX_RESTARTS
        && grants.isEnabled({ organizationId, memberId, providerId: provider.id, digest: provider.digest })
        && isAssigned(organizationId, memberId, provider.id, provider.digest, provider.revision)
      if (!canRestart) {
        entry.state = "failed"
        entry.lastError = stderr.trim() || `Exited (${code ?? "signal"})`
        return
      }
      entry.restartTimes.push(now)
      entry.restarts += 1
      entry.state = "restarting"
      const delayMs = Math.min(250 * 2 ** (entry.restartTimes.length - 1), 2_000)
      entry.restartTimer = setTimeout(() => {
        entry.restartTimer = null
        if (entry.stopping || instances.get(entry.key) !== entry) return
        entry.starting = spawnChild(entry).catch(error => {
          entry.state = "failed"
          entry.lastError = error instanceof Error ? error.message : "Restart failed"
        })
      }, delayMs)
      entry.restartTimer.unref?.()
    })
  }

  async function ensureRunning({ organizationId, memberId, provider, release: suppliedRelease = undefined }) {
    if (disposed) throw new Error("Local backend supervisor is closed.")
    const key = runtimeKey(organizationId, memberId, provider.id, provider.digest)
    if (!grants.isEnabled({ organizationId, memberId, providerId: provider.id, digest: provider.digest })) {
      throw new Error("Local backend is not enabled.")
    }
    if (!isAssigned(organizationId, memberId, provider.id, provider.digest, provider.revision)) {
      throw new Error("Local backend is not assigned in the current session.")
    }
    const existing = instances.get(key)
    if (existing && !existing.stopping) {
      if (existing.state === "running" && existing.service) return existing
      if (existing.state === "restarting" && existing.restartTimer) {
        clearTimeout(existing.restartTimer)
        existing.restartTimer = null
        existing.starting = spawnChild(existing)
      }
      if (existing.starting) {
        await existing.starting
        if (existing.state === "running" && existing.service) return existing
      }
      if (existing.state === "failed") {
        stopInstance(key, "stopped")
      }
    }

    const release = suppliedRelease ?? releases.get(key)
    if (!release) throw new Error("Local backend release has not been verified.")
    const verified = await verifyExtensionRelease(release, provider.digest)
    if (!isLocalBackend(verified.backend)) throw new Error("Release does not declare a local backend.")
    if (verified.backend.local.platforms && !verified.backend.local.platforms.some(item => item === platform)) {
      throw new Error(`Local backend does not support ${platform}.`)
    }
    const reviewed = reviewDescriptor(verified.backend.descriptor)
    releases.set(key, verified)

    const entry = {
      key,
      organizationId,
      memberId,
      provider: { id: provider.id, revision: provider.revision, digest: provider.digest },
      release: verified,
      descriptor: reviewed.descriptor,
      descriptorDigest: reviewed.digest,
      offers: verified.backend.provides ?? {},
      lifetime: new AbortController(),
      stopping: false,
      state: "starting",
      restarts: 0,
      restartTimes: [],
      restartTimer: null,
      lastError: null,
      child: null,
      token: null,
      origin: null,
      service: null,
      starting: null,
    }
    instances.set(key, entry)
    entry.starting = spawnChild(entry)
    try {
      await entry.starting
    } catch (error) {
      stopInstance(key, "failed")
      throw error
    }
    return entry
  }

  async function ensureMcp() {
    if (!mcpEnabled || disposed) return null
    if (mcpServer) return mcpServer
    if (!mcpStarting) {
      mcpStarting = createLocalBackendAgentMcp({
        discoveryFile: join(directory, "local-extension-mcp.json"),
        async getBackends(signal) {
          if (!session || disposed) return []
          const result = []
          for (const entry of instances.values()) {
            signal.throwIfAborted()
            if (entry.stopping || entry.state !== "running" || !entry.service) continue
            const scope = {
              organizationId: entry.organizationId,
              memberId: entry.memberId,
              providerId: entry.provider.id,
              digest: entry.provider.digest,
            }
            if (!grants.isAgentToolsEnabled(scope)) continue
            if (!isAssigned(entry.organizationId, entry.memberId, entry.provider.id, entry.provider.digest, entry.provider.revision)) continue
            const agentTools = entry.release.backend.local.agentTools ?? []
            const machines = entry.offers.machines ?? []
            if (!agentTools.length && !machines.length) continue
            result.push({
              organizationId: entry.organizationId,
              memberId: entry.memberId,
              sessionId: session.sessionId,
              provider: entry.provider,
              descriptor: entry.descriptor,
              descriptorDigest: entry.descriptorDigest,
              agentTools,
              machines,
              service: entry.service,
              authorize: () => !disposed && !entry.stopping && entry.state === "running"
                && grants.isAgentToolsEnabled(scope)
                && isAssigned(entry.organizationId, entry.memberId, entry.provider.id, entry.provider.digest, entry.provider.revision),
              reserve: ({ requestId }) => reserveFor(entry.key, requestId),
              safe: value => safeContainsToken(value, entry.token),
            })
          }
          return result
        },
      }).then(server => {
        mcpServer = server
        return server
      })
    }
    return await mcpStarting
  }

  function hasActiveAgentBackends() {
    if (!session || disposed) return false
    for (const entry of instances.values()) {
      if (entry.stopping) continue
      const scope = {
        organizationId: entry.organizationId,
        memberId: entry.memberId,
        providerId: entry.provider.id,
        digest: entry.provider.digest,
      }
      if (!grants.isAgentToolsEnabled(scope)) continue
      if (!isAssigned(entry.organizationId, entry.memberId, entry.provider.id, entry.provider.digest, entry.provider.revision)) continue
      if (entry.release.backend.local.agentTools?.length || entry.offers.machines?.length) return true
    }
    return false
  }

  async function closeMcpIfUnused() {
    if (hasActiveAgentBackends()) return
    const current = mcpServer
    mcpServer = null
    mcpStarting = null
    if (current) await current.close().catch(() => {})
  }

  return Object.freeze({
    syncSession(next) {
      if (!next || !next.organizationId || !next.memberId || !Array.isArray(next.pins)) {
        session = null
        for (const key of [...instances.keys()]) stopInstance(key)
        void closeMcpIfUnused()
        return
      }
      const pins = new Map()
      for (const pin of next.pins) {
        if (pin && typeof pin.id === "string" && typeof pin.digest === "string" && Number.isInteger(pin.revision)) {
          pins.set(pin.id, { id: pin.id, revision: pin.revision, digest: pin.digest, localBackend: Boolean(pin.localBackend) })
        }
      }
      const sameOwner = session && session.organizationId === next.organizationId && session.memberId === next.memberId
      session = {
        organizationId: next.organizationId,
        userId: next.userId ?? "",
        memberId: next.memberId,
        sessionId: sameOwner ? session.sessionId : randomUUID(),
        pins,
      }
      for (const [key, entry] of [...instances.entries()]) {
        if (!isAssigned(entry.organizationId, entry.memberId, entry.provider.id, entry.provider.digest, entry.provider.revision)
          || !grants.isEnabled({ organizationId: entry.organizationId, memberId: entry.memberId, providerId: entry.provider.id, digest: entry.provider.digest })) {
          stopInstance(key)
        }
      }
      void closeMcpIfUnused()
    },

    async registerRelease({ organizationId, memberId, provider, release }) {
      if (!isAssigned(organizationId, memberId, provider.id, provider.digest, provider.revision)) {
        throw new Error("Local backend is not assigned in the current session.")
      }
      const verified = await verifyExtensionRelease(release, provider.digest)
      if (!isLocalBackend(verified.backend)) throw new Error("Release does not declare a local backend.")
      const key = runtimeKey(organizationId, memberId, provider.id, provider.digest)
      releases.set(key, verified)
      if (grants.isEnabled({ organizationId, memberId, providerId: provider.id, digest: provider.digest })) {
        await ensureRunning({ organizationId, memberId, provider, release: verified })
        if (grants.isAgentToolsEnabled({ organizationId, memberId, providerId: provider.id, digest: provider.digest })) {
          await ensureMcp()
        }
      }
      return this.status({ organizationId, memberId, providerId: provider.id, digest: provider.digest })
    },

    async enable({ organizationId, memberId, provider, release, agentTools = false }) {
      if (!isAssigned(organizationId, memberId, provider.id, provider.digest, provider.revision)) {
        throw new Error("Local backend is not assigned in the current session.")
      }
      const verified = await verifyExtensionRelease(release, provider.digest)
      if (!isLocalBackend(verified.backend)) throw new Error("Release does not declare a local backend.")
      if (verified.backend.local.platforms && !verified.backend.local.platforms.some(item => item === platform)) {
        throw new Error(`Local backend does not support ${platform}.`)
      }
      for (const [existingKey, existing] of [...instances.entries()]) {
        if (existing.organizationId === organizationId && existing.memberId === memberId && existing.provider.id === provider.id && existing.provider.digest !== provider.digest) {
          stopInstance(existingKey)
        }
      }
      grants.approve(
        { organizationId, memberId, providerId: provider.id, digest: provider.digest },
        { agentTools: Boolean(agentTools), programs: verified.backend.local.programs ?? [] },
      )
      const key = runtimeKey(organizationId, memberId, provider.id, provider.digest)
      releases.set(key, verified)
      await ensureRunning({ organizationId, memberId, provider, release: verified })
      if (agentTools) await ensureMcp()
      return this.status({ organizationId, memberId, providerId: provider.id, digest: provider.digest })
    },

    disable({ organizationId, memberId, providerId, digest }) {
      grants.revoke({ organizationId, memberId, providerId, digest })
      for (const [key, entry] of [...instances.entries()]) {
        if (entry.organizationId === organizationId && entry.memberId === memberId && entry.provider.id === providerId && (!digest || entry.provider.digest === digest)) {
          stopInstance(key)
        }
      }
      void closeMcpIfUnused()
      return this.status({ organizationId, memberId, providerId, digest })
    },

    status({ organizationId, memberId, providerId, digest }) {
      const key = digest ? runtimeKey(organizationId, memberId, providerId, digest) : null
      const entry = key ? instances.get(key) : null
      const grant = digest ? grants.get({ organizationId, memberId, providerId, digest }) : null
      const release = key ? releases.get(key) : null
      const platforms = release?.backend?.local?.platforms
      return {
        granted: grant?.enabled === true,
        agentTools: grant?.enabled === true && grant.agentTools === true,
        state: entry?.state ?? "stopped",
        restarts: entry?.restarts ?? 0,
        lastError: entry?.lastError ?? null,
        platformSupported: !platforms || platforms.some(item => item === platform),
        mcpUrl: mcpServer?.url ?? null,
      }
    },

    async attachPort({ port, organizationId, memberId, consumer, provider, permissions, allowSelf = false, signal }) {
      if (!session || session.organizationId !== organizationId || session.memberId !== memberId) {
        port.close()
        return
      }
      if (!isAssigned(organizationId, memberId, consumer.id, consumer.digest, consumer.revision)
        || !isAssigned(organizationId, memberId, provider.id, provider.digest, provider.revision)) {
        port.close()
        return
      }
      const allowedPermissions = new Set(Array.isArray(permissions) ? permissions : [])
      let entry
      try {
        entry = await ensureRunning({ organizationId, memberId, provider })
      } catch {
        port.close()
        return
      }
      const combined = signal ? AbortSignal.any([signal, entry.lifetime.signal]) : entry.lifetime.signal
      let closePort
      try {
        closePort = serveLocalBackend({
          port,
          signal: combined,
          allowSelf,
          scope: {
            organizationId,
            actor: { organizationId, memberId, kind: "person" },
            provider: entry.provider,
            consumer: { id: consumer.id, revision: consumer.revision, digest: consumer.digest },
            sessionId: session.sessionId,
          },
          service: entry.service,
          descriptor: entry.descriptor,
          descriptorDigest: entry.descriptorDigest,
          offers: entry.offers,
          authorize: ({ permission }) => !disposed && !entry.stopping && entry.state === "running"
            && grants.isEnabled({ organizationId, memberId, providerId: provider.id, digest: provider.digest })
            && isAssigned(organizationId, memberId, provider.id, provider.digest, provider.revision)
            && isAssigned(organizationId, memberId, consumer.id, consumer.digest, consumer.revision)
            && (allowSelf && consumer.id === provider.id ? true : allowedPermissions.has(permission)),
          reserve: ({ requestId }) => reserveFor(entry.key, requestId),
          safe: value => safeContainsToken(value, entry.token),
        })
      } catch {
        port.close()
        return
      }
      let set = activePorts.get(entry.key)
      if (!set) {
        set = new Set()
        activePorts.set(entry.key, set)
      }
      const wrappedClose = () => {
        set.delete(wrappedClose)
        closePort()
      }
      set.add(wrappedClose)
      port.once?.("close", () => set.delete(wrappedClose))
      return wrappedClose
    },

    async getMcpServer() {
      return await ensureMcp()
    },

    async stopAll() {
      disposed = true
      session = null
      for (const key of [...instances.keys()]) stopInstance(key)
      if (mcpServer) {
        const current = mcpServer
        mcpServer = null
        await current.close()
      }
    },
  })
}
