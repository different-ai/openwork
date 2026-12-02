import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { DifferentlyComputerConfig } from "./config.js"
import { DifferentlyComputerError } from "./workbot-computers.js"

const metadata = z.object({ openwork: z.object({ orgId: z.string().optional(), userId: z.string().optional(), conversationId: z.string() }) })
const workspace = z.object({ id: z.string(), projectId: z.string(), operationId: z.string().optional() })
const page = z.object({ items: z.array(workspace) })
export const openResult = z.object({
  sandboxId: z.string(), pool: z.string(),
  action: z.enum(["initialized", "reused", "resumed", "restarted", "restored"]),
  statePreserved: z.enum(["none", "live", "memory", "disk", "files"]),
  processesPreserved: z.boolean(), checkpointAt: z.iso.datetime({ offset: true }).optional(),
})
const operation = z.object({ id: z.string(), workspaceId: z.string(), kind: z.string().optional(), status: z.string(), result: openResult.optional() })
export const workspaceBinding = z.object({
  legacyContract: z.boolean().optional(), creating: z.boolean().optional(), id: z.string().optional(),
  pending: z.object({ key: z.string().optional(), id: z.string().optional(), initializeEmpty: z.boolean().optional(), metadata: metadata.optional() }).optional(),
  result: openResult.optional(),
})

export type WorkspaceBinding = z.infer<typeof workspaceBinding>
export type WorkbotMetadata = z.infer<typeof metadata>
type Connection = Pick<DifferentlyComputerConfig, "url" | "apiKey" | "projectId" | "template" | "contractCommit" | "seed">

class ContractError extends Error {
  constructor(readonly status: number, readonly code?: string) { super("Differently workspace request failed") }
  get refused() { return [400, 401, 403, 404, 422].includes(this.status) }
}

export function differentlyWorkspaces(config: Connection, send: typeof fetch = fetch) {
  async function request<T>(schema: z.ZodType<T>, path: string, write?: { body: object; key?: string }): Promise<T> {
    const response = await send(config.url + path, {
      method: write ? "POST" : "GET", redirect: "error",
      headers: { Authorization: `Bearer ${config.apiKey}`, ...(write ? { "Content-Type": "application/json" } : {}), ...(write?.key ? { "Idempotency-Key": write.key } : {}) },
      body: write ? JSON.stringify(write.body) : undefined,
      signal: AbortSignal.timeout(8000),
    })
    const payload: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = z.object({ error: z.object({ code: z.string() }) }).safeParse(payload)
      throw new ContractError(response.status, error.success ? error.data.error.code : undefined)
    }
    return schema.parse(payload)
  }
  const resource = (id: string) => "/v1/workspaces/" + encodeURIComponent(id)
  let compatible: Promise<boolean> | undefined
  function supportsMetadata() {
    if (!config.contractCommit) return Promise.resolve(false)
    compatible ??= request(z.object({ commit: z.string() }), "/version").then(({ commit }) =>
      /^[a-f0-9]{7,40}$/.test(commit) && config.contractCommit?.startsWith(commit) === true,
    ).catch(() => { compatible = undefined; return false })
    return compatible
  }
  async function verifyPortable() {
    if (!await supportsMetadata()) return false
    try {
      await request(page, "/v1/workspaces?limit=1")
    } catch (error) {
      if (error instanceof ContractError && (error.status === 404 || error.code === "unsupported_operation")) return false
      throw error
    }
    if (config.seed) {
      await request(z.object({ publishedAt: z.iso.datetime({ offset: true }) }),
        `/v1/workspace-seeds/${encodeURIComponent(config.seed.name)}/${encodeURIComponent(config.seed.version)}`)
    }
    return true
  }
  async function open(input: {
    ids: WorkbotMetadata; read(): WorkspaceBinding; save(state: WorkspaceBinding): void;
    allowNew(): Promise<boolean>; wait?: (ms: number) => Promise<void>;
  }) {
    let state = input.read()
    const save = (next: WorkspaceBinding) => { input.save(next); state = next }
    const wait = input.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    try {
      if (!state.id) {
        if (state.creating) throw new DifferentlyComputerError("differently_workspace_create_unknown", "A workspace create response was lost. Ask your admin to reconcile the create before trying again.")
        if (!await input.allowNew()) throw new DifferentlyComputerError("differently_disabled", "New Differently workspaces are turned off.")
        save({ creating: true })
        try {
          const created = await request(workspace, "/v1/workspaces", { body: {
            template: config.template, directory: "/workspace/project", projectId: config.projectId,
            seed: config.seed, metadata: input.ids, checkpointIntervalSeconds: 300,
            requirements: { capabilities: ["exec", "files", "ports.expose", "workspace.restore"], preferredCapabilities: ["lifecycle.pause-resume"] },
          } })
          if (created.projectId !== config.projectId) throw new Error("Differently returned a workspace from another project")
          save({ id: created.id })
        } catch (error) {
          if (error instanceof ContractError && error.refused) save({})
          throw error
        }
      }
      const id = state.id
      if (!id) throw new Error("Workspace ID is unavailable")
      if (!state.pending) {
        const current = await request(workspace, resource(id))
        if (current.operationId) {
          const active = await request(operation, resource(id) + "/operations/" + encodeURIComponent(current.operationId))
          if (active.kind !== "open") throw new DifferentlyComputerError("differently_workspace_pending", "Differently is saving or moving this workspace. Try again in a moment.")
          save({ ...state, pending: { id: current.operationId } })
        } else {
          if (!await input.allowNew()) return null
          save({ ...state, pending: { key: randomUUID(), initializeEmpty: !config.seed && !state.result, metadata: input.ids } })
        }
      }
      const pending = state.pending
      if (!pending) throw new Error("Workspace operation is unavailable")
      if (!pending.id && !pending.key) throw new Error("Workspace request identity is unavailable")
      let job: z.infer<typeof operation>
      try {
        const read = (operationId: string) => request(operation, resource(id) + "/operations/" + encodeURIComponent(operationId))
        job = pending.id ? await read(pending.id) : await request(operation, resource(id) + "/open", {
          key: pending.key, body: { ...(pending.initializeEmpty ? { initializeEmpty: true } : {}), sandboxMetadata: pending.metadata },
        })
        if (job.workspaceId !== id) throw new Error("Differently returned an operation for another workspace")
        save({ ...state, pending: { ...pending, id: job.id } })
        for (let attempt = 0; attempt < 20 && !["succeeded", "failed"].includes(job.status); attempt++) {
          await wait(500)
          job = await read(job.id)
        }
      } catch (error) {
        if (error instanceof ContractError && error.refused && !pending.id) save({ id, result: state.result })
        throw error
      }
      if (job.workspaceId !== id) throw new Error("Differently returned an operation for another workspace")
      if (job.status === "failed") {
        save({ id, result: state.result })
        throw new DifferentlyComputerError("differently_workspace_failed", "Differently couldn't open the workspace. Retry or ask your admin to check placement and the last checkpoint.")
      }
      if (job.status !== "succeeded" || !job.result) throw new DifferentlyComputerError("differently_workspace_pending", "Your workspace is opening. Try again in a moment.")
      save({ id, result: job.result.action === "reused" && state.result?.sandboxId === job.result.sandboxId ? state.result : job.result })
      return job.result.sandboxId
    } catch (error) {
      if (error instanceof DifferentlyComputerError) throw error
      if (error instanceof ContractError && ["no_eligible_pool", "unsupported_capability", "quota_exceeded"].includes(error.code ?? "")) {
        throw new DifferentlyComputerError("differently_workspace_failed", "Differently couldn't place this workspace. Ask your admin to check quota and eligible pools.")
      }
      if (state.creating) throw new DifferentlyComputerError("differently_workspace_create_unknown", "A workspace create response was lost. Ask your admin to reconcile the create before trying again.")
      if (state.pending) throw new DifferentlyComputerError("differently_workspace_pending", "The workspace operation may still be running. Retry to follow the same operation.")
      throw new DifferentlyComputerError("differently_connection", "Ask your workspace admin to verify the Differently project, template and workspace seed.")
    }
  }
  return { supportsMetadata, verifyPortable, open }
}
