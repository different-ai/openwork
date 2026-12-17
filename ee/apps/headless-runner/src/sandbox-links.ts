import { createHash } from "node:crypto"
import { z } from "zod"
import {
  SANDBOX_LINK_CAPABILITIES, SANDBOX_LINK_SCOPES, sandboxRunnerDecisionSchema, sandboxRunnerLinkSchema,
  type SandboxRunnerLink, type SandboxRunnerUse,
} from "@openwork/types/den/sandbox-link"
import type { Config, DenCallbackConfig, DifferentlyComputerConfig } from "./config.js"
import type { DifferentlyTarget } from "./session-computers.js"
import type { Session } from "./store.js"

const LOOKUP_TTL_MS = 30_000
const decisionResponse = sandboxRunnerDecisionSchema.extend({ link: z.unknown().optional() })
const legacyRolloutResponse = z.object({ enabled: z.boolean(), portable: z.boolean().default(false) })
const linkResponse = sandboxRunnerLinkSchema.extend({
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
const callerResponse = z.object({ projectId: z.string(), operator: z.boolean().optional(), scopes: z.array(z.string()) })

type SandboxScope = { organizationId: string | undefined; use: SandboxRunnerUse }

export function sessionSandboxScope(session: Pick<Session, "owner" | "profile" | "differentlyOrganizationId"> | null): SandboxScope {
  if (session?.profile === "agent_chat") {
    const owner = session.owner ?? ""
    const organizationId = /^agent-chat:(org_[a-z0-9]+):[^:]+$/.exec(owner)?.[1]
      ?? /^agent-slack:(org_[a-z0-9]+):[^:]+:[^:]+$/.exec(owner)?.[1]
    return { organizationId, use: "agent_computer" }
  }
  return {
    organizationId: session?.differentlyOrganizationId,
    use: session?.owner?.startsWith("wb:") ? "workbot_computer" : "agent_computer",
  }
}

type Rollout = { enabled: boolean; portable: boolean }
type Lookup = Rollout & { link?: SandboxRunnerLink }

async function readSandboxLink(config: DenCallbackConfig, organizationId: string, use: SandboxRunnerUse, send: typeof fetch): Promise<Lookup | null> {
  const encoded = encodeURIComponent(organizationId)
  const request = (path: string) => send(new URL(path, config.denApiUrl), {
    headers: { Authorization: `Bearer ${config.callbackToken}` },
    redirect: "error", signal: AbortSignal.timeout(3000),
  })
  try {
    const response = await request(`/v1/headless/sandbox-link/${encoded}?use=${use}`)
    if (response.status === 404 && use === "workbot_computer") {
      const legacy = await request(`/v1/headless/workbot-differently/${encoded}`)
      if (legacy.status !== 200) return null
      const parsed = legacyRolloutResponse.safeParse(await legacy.json())
      return parsed.success ? parsed.data : null
    }
    if (response.status !== 200) return null
    const parsed = decisionResponse.safeParse(await response.json())
    if (!parsed.success || parsed.data.use !== use) return null
    const link = linkResponse.safeParse(parsed.data.link)
    return { enabled: parsed.data.enabled, portable: use === "workbot_computer" && parsed.data.portable, link: link.success ? link.data : undefined }
  } catch {
    return null
  }
}

export class DifferentlyComputerError extends Error {
  constructor(readonly code: "differently_disabled" | "differently_connection" | "differently_workspace_pending" | "differently_workspace_failed" | "differently_workspace_create_unknown", message: string) {
    super(message)
  }
}

export const connectionError = () => new DifferentlyComputerError("differently_connection", "Ask your OpenWork admin to verify the Differently project key, template and pool capabilities.")

export function differentlyPolicy(
  config: DifferentlyComputerConfig,
  send: typeof fetch = fetch,
  readRollout: (use: SandboxRunnerUse) => Promise<Rollout | null> = use =>
    use === "workbot_computer" ? readSandboxLink(config, config.organizationId, use, send) : Promise.resolve(null),
) {
  const backend = "differently:" + createHash("sha256").update(JSON.stringify([config.organizationId, config.url, config.projectId])).digest("hex")
  const enabled = async (use: SandboxRunnerUse = "workbot_computer") => (await readRollout(use))?.enabled === true
  const portable = async (use: SandboxRunnerUse = "workbot_computer") => {
    if (use !== "workbot_computer") return false
    const policy = await readRollout(use)
    return policy?.enabled === true && policy.portable
  }
  async function allowCreate(use: SandboxRunnerUse = "workbot_computer") {
    if (!await enabled(use).catch(() => false)) {
      throw new DifferentlyComputerError("differently_disabled", "New Differently computers are turned off for this kind of work. Ask your OpenWork admin to check the sandbox settings.")
    }
  }
  async function verifyProject() {
    try {
      const response = await send(`${config.url}/v1/me`, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        redirect: "error", signal: AbortSignal.timeout(3000),
      })
      if (response.ok) {
        const caller = callerResponse.safeParse(await response.json())
        if (caller.success && !caller.data.operator && caller.data.projectId === config.projectId
          && SANDBOX_LINK_SCOPES.every(scope => caller.data.scopes.includes(scope))) return
      }
    } catch {
      throw connectionError()
    }
    throw connectionError()
  }
  return { backend, enabled, portable, allowCreate, verifyProject, requiredCapabilities: SANDBOX_LINK_CAPABILITIES }
}

export function rememberDifferentlyProject(check: () => Promise<void>) {
  let pending: Promise<void> | undefined
  return () => {
    pending ??= check().catch(() => {
      pending = undefined
      throw connectionError()
    })
    return pending
  }
}

function linkIdentity(organizationId: string, link: SandboxRunnerLink) {
  const { url, projectId, template, apiKey, portMode, contractCommit } = link
  return createHash("sha256").update(JSON.stringify([organizationId, url, projectId, template, apiKey, portMode, contractCommit ?? null])).digest("hex")
}

type Snapshot = { identity: string; target: DifferentlyTarget; enabled: boolean }
type Entry = {
  expiresAt: number
  fresh: Snapshot | null
  latest?: Snapshot | null
  pending?: Promise<void>
}

export function sandboxLinks(input: {
  den: DenCallbackConfig
  lifecycle: Config["computerLifecycle"]
  create(config: DifferentlyComputerConfig, policy: ReturnType<typeof differentlyPolicy>): Pick<DifferentlyTarget, "computer" | "verifyTemplate">
  fetch?: typeof fetch
  now?: () => number
}) {
  const { den, lifecycle, create, fetch: send = fetch, now = Date.now } = input
  const organizations = new Map<string, Map<SandboxRunnerUse, Entry>>()

  function createTarget(organizationId: string, link: SandboxRunnerLink, identity: string): DifferentlyTarget {
    const config = { ...den, ...lifecycle, ...link, organizationId, gateway: link.portMode === "gateway" }
    const policy = differentlyPolicy(config, send, async use => {
      const fresh = await readSandboxLink(den, organizationId, use, send)
      return fresh?.link && linkIdentity(organizationId, fresh.link) === identity ? fresh : null
    })
    return { ...create(config, policy), backend: policy.backend, verifyProject: rememberDifferentlyProject(policy.verifyProject) }
  }

  async function refresh(organizationId: string, use: SandboxRunnerUse, entry: Entry, uses: Map<SandboxRunnerUse, Entry>) {
    const answer = await readSandboxLink(den, organizationId, use, send)
    if (!answer) return null
    if (!answer.link) {
      entry.latest = null
      return null
    }
    const identity = linkIdentity(organizationId, answer.link)
    const shared = [...uses.values()].find(other => other.latest?.identity === identity)?.latest
    const target = shared?.target ?? createTarget(organizationId, answer.link, identity)
    entry.latest = { identity, enabled: answer.enabled, target }
    return entry.latest
  }

  async function resolve(organizationId: string, use: SandboxRunnerUse, options?: { bound: boolean }) {
    const uses = organizations.get(organizationId) ?? new Map<SandboxRunnerUse, Entry>()
    organizations.set(organizationId, uses)
    const entry = uses.get(use) ?? { expiresAt: -Infinity, fresh: null }
    uses.set(use, entry)
    if (now() >= entry.expiresAt) {
      entry.pending ??= refresh(organizationId, use, entry, uses).then(result => {
        entry.fresh = result
        entry.expiresAt = now() + LOOKUP_TTL_MS
      }).finally(() => { entry.pending = undefined })
      await entry.pending
    }
    return entry.fresh ?? (options?.bound ? entry.latest : null)
  }

  return { resolve, lastKnown: (organizationId: string, use: SandboxRunnerUse) => organizations.get(organizationId)?.get(use)?.latest }
}

export type SandboxLinks = ReturnType<typeof sandboxLinks>
