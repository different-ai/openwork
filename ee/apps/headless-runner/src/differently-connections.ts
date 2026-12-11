import { createHash } from "node:crypto"
import { z } from "zod"
import { workbotDifferentlyRunnerConnectionSchema, type WorkbotDifferentlyRunnerConnection } from "@openwork/types/den/workbot-differently"
import type { Config, DenCallbackConfig, DifferentlyComputerConfig } from "./config.js"
import { differentlyFlagsSchema, differentlyPolicy, fetchDifferentlyPolicy, rememberDifferentlyProject, type DifferentlyTarget } from "./workbot-computers.js"

const LOOKUP_TTL_MS = 30_000
const policyResponse = differentlyFlagsSchema.extend({ connection: z.unknown().optional() })
const connectionResponse = workbotDifferentlyRunnerConnectionSchema.extend({
  url: z.string().refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return !url.username && !url.password && !url.search && !url.hash
      && (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
  }),
  apiKey: z.string().min(1),
  projectId: z.string().min(1),
  template: z.string().min(1),
})

function connectionIdentity(organizationId: string, connection: WorkbotDifferentlyRunnerConnection) {
  const { url, projectId, template, apiKey, portMode, contractCommit } = connection
  return createHash("sha256").update(JSON.stringify([organizationId, url, projectId, template, apiKey, portMode, contractCommit ?? null])).digest("hex")
}

type Snapshot = { identity: string; target: DifferentlyTarget; enabled: boolean }
type Entry = {
  expiresAt: number
  fresh: Snapshot | null
  latest?: Snapshot | null
  pending?: Promise<void>
}

export function differentlyConnections(input: {
  den: DenCallbackConfig
  lifecycle: Config["computerLifecycle"]
  create(config: DifferentlyComputerConfig, policy: ReturnType<typeof differentlyPolicy>): Pick<DifferentlyTarget, "computer" | "verifyTemplate">
  fetch?: typeof fetch
  now?: () => number
}) {
  const { den, lifecycle, create, fetch: send = fetch, now = Date.now } = input
  const entries = new Map<string, Entry>()

  async function read(organizationId: string) {
    const flags = policyResponse.safeParse(await fetchDifferentlyPolicy(den, organizationId, send).catch(() => null))
    if (!flags.success) return null
    const { enabled, portable, connection } = flags.data
    const parsed = connectionResponse.safeParse(connection)
    return { enabled, portable, connection: parsed.success ? parsed.data : undefined }
  }

  async function refresh(organizationId: string, entry: Entry) {
    const answer = await read(organizationId)
    if (!answer) return null
    const connection = answer.connection
    if (!connection) {
      entry.latest = null
      return null
    }
    const identity = connectionIdentity(organizationId, connection)
    if (entry.latest?.identity === identity) {
      entry.latest = { ...entry.latest, enabled: answer.enabled }
      return entry.latest
    }
    const config = { ...den, ...lifecycle, ...connection, organizationId, gateway: connection.portMode === "gateway" }
    const policy = differentlyPolicy(config, send, async () => {
      const fresh = await read(organizationId)
      return fresh?.connection && connectionIdentity(organizationId, fresh.connection) === identity ? fresh : null
    })
    const target = { ...create(config, policy), backend: policy.backend, verifyProject: rememberDifferentlyProject(policy.verifyProject) }
    entry.latest = { identity, enabled: answer.enabled, target }
    return entry.latest
  }

  async function resolve(organizationId: string, options?: { bound: boolean }) {
    const entry: Entry = entries.get(organizationId) ?? { expiresAt: -Infinity, fresh: null }
    entries.set(organizationId, entry)
    if (now() >= entry.expiresAt) {
      entry.pending ??= refresh(organizationId, entry).then(result => {
        entry.fresh = result
        entry.expiresAt = now() + LOOKUP_TTL_MS
      }).finally(() => { entry.pending = undefined })
      await entry.pending
    }
    return entry.fresh ?? (options?.bound ? entry.latest : null)
  }

  return { resolve, lastKnown: (organizationId: string) => entries.get(organizationId)?.latest }
}

export type DifferentlyConnections = ReturnType<typeof differentlyConnections>
