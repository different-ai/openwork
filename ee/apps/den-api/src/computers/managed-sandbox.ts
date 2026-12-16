import { createHash } from "node:crypto"
import { promisify } from "node:util"
import { gunzip } from "node:zlib"
import { SCOPE_LABEL, ensureRunning, sandboxName, withBlocks, type SandboxHandle, type SandboxProvider, type SandboxSpec } from "@openwork/sandbox"
import { COMPUTER_FILE_MAX_BYTES, type ComputerToolCall } from "@openwork/types/den/computers"
import { CLOUD_CHAT_MANAGED_COMPUTER_ID } from "@openwork/types/den/remote-sessions"
import { z } from "zod"
import { readArchivedFile } from "./workspace-archive.js"

export const MANAGED_COMPUTER_ID = CLOUD_CHAT_MANAGED_COMPUTER_ID
export const MANAGED_FOLDER = "/shared"
export const MANAGED_WORKSPACE_LIMITS: WorkspaceLimits = { maxFiles: 2_000, maxBytes: 64 * 1024 * 1024 }
export const MANAGED_FILE_OPEN_LIMIT = COMPUTER_FILE_MAX_BYTES

export type WorkspaceLimits = { maxFiles: number; maxBytes: number }

export type WorkspaceBlobs = {
  put(key: string, bytes: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
}

type ToolHostResult = {
  content: { text: string }[]
  metadata: { truncated: boolean; exitCode?: number }
}

type ToolHost = {
  execute(tool: string, input: unknown, call: { sessionID: string; signal: AbortSignal }): Promise<ToolHostResult>
}

export type SandboxExecutionResult = { output: string; truncated: boolean; exitCode?: number }

export function sandboxExecutionResult(tool: ComputerToolCall["tool"], output: string, { truncated, exitCode }: ToolHostResult["metadata"]): SandboxExecutionResult {
  return {
    output: exitCode === undefined || exitCode === 0 ? output : `Exited with code ${exitCode}.\n${output}`,
    truncated,
    ...(tool === "shell" && exitCode !== undefined ? { exitCode } : {}),
  }
}

export type ManagedSandboxOptions = {
  provider: SandboxProvider
  blobs: WorkspaceBlobs
  scope: string
  createToolHost(deps: { provider: SandboxProvider; acquire(): Promise<SandboxHandle>; cwd: string; onJobFinished(): Promise<void> }): ToolHost
  isToolFailure(error: unknown): boolean
  limits?: WorkspaceLimits
}

export class ManagedSandboxFailure extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const sha = z.string().regex(/^[a-f0-9]{64}$/)
const manifestSchema = z.strictObject({
  version: z.literal(1),
  workspace: z.string().min(1),
  generation: z.number().int().min(1),
  fingerprint: sha,
  archive: z.strictObject({ key: z.string().min(1), size: z.number().int().min(0), sha256: sha }),
  files: z.array(z.strictObject({ path: z.string().min(1), size: z.number().int().min(0), sha256: sha })),
  savedAt: z.iso.datetime(),
})
export type WorkspaceManifest = z.infer<typeof manifestSchema>

const workspacePattern = /^[A-Za-z0-9_-]{1,120}(\/[A-Za-z0-9_-]{1,120}){0,3}$/
const state = "/var/lib/openwork-workspace"
const marker = `${state}/generation`
const listing = `${state}/listing`
const outgoing = `${state}/workspace.tar.gz`
const incoming = "/tmp/openwork-workspace.tar.gz"
const tooManyFiles = 66
const tooManyBytes = 67
const mutating: ReadonlySet<ComputerToolCall["tool"]> = new Set(["write", "edit", "shell"])
const startTimeout = { timeoutMs: 120_000 }
const transferTimeout = { timeoutMs: 120_000 }
const encoder = new TextEncoder()
const text = new TextDecoder("utf-8", { fatal: true })
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const unpack = promisify(gunzip)
const megabytes = (bytes: number) => Math.floor(bytes / (1024 * 1024))

export const missingSandboxFile = () => new ManagedSandboxFailure(409, "file_not_found", "That file is not in the Cloud sandbox.")
export const sandboxFileTooLarge = (maxBytes: number) => new ManagedSandboxFailure(409, "file_too_large",
  `This file is too large to open here. Files up to ${megabytes(maxBytes)} MB can be opened.`)

export const manifestKey = (workspace: string) => `${workspace}/manifest.json`
const archiveKey = (workspace: string, generation: number) => `${workspace}/generation-${generation}.tar.gz`

const fingerprintScript = ["set -eu", `mkdir -p ${MANAGED_FOLDER}`, `cd ${MANAGED_FOLDER}`, "tar -cf - . | sha256sum"].join("\n")

function packScript(limits: WorkspaceLimits) {
  return [
    "set -eu",
    `mkdir -p ${state} ${MANAGED_FOLDER}`,
    `cd ${MANAGED_FOLDER}`,
    `[ "$(find . -type f | wc -l)" -le ${limits.maxFiles} ] || exit ${tooManyFiles}`,
    `find . -type f -exec stat -c '%s %n' {} + > ${state}/sizes`,
    "bytes=0",
    `while read -r size name; do bytes=$((bytes + size)); done < ${state}/sizes`,
    `[ "$bytes" -le ${limits.maxBytes} ] || exit ${tooManyBytes}`,
    `{ cat ${state}/sizes; echo; find . -type f -exec sha256sum {} +; } > ${listing}`,
    `tar -cf ${state}/workspace.tar .`,
    `fingerprint=$(sha256sum < ${state}/workspace.tar)`,
    `gzip -nf ${state}/workspace.tar`,
    `archive=$(sha256sum < ${outgoing})`,
    `printf '%s %s\\n' "\${fingerprint%% *}" "\${archive%% *}"`,
  ].join("\n")
}

function restoreScript(hasArchive: boolean) {
  return [
    "set -eu",
    `rm -f ${marker}`,
    `mkdir -p ${state} ${MANAGED_FOLDER}`,
    `find ${MANAGED_FOLDER} -mindepth 1 -delete`,
    ...(hasArchive ? [`tar -xzf ${incoming} -C ${MANAGED_FOLDER}`, `rm -f ${incoming}`] : []),
  ].join("\n")
}

function parseListing(bytes: Uint8Array): WorkspaceManifest["files"] | null {
  let source: string
  try { source = text.decode(bytes) } catch { return null }
  const split = source.indexOf("\n\n")
  const sizeLines = split < 0 ? [] : source.slice(0, split).split("\n")
  const hashLines = source.slice(split < 0 ? 1 : split + 2).split("\n").filter(Boolean)
  const sizes = new Map<string, number>()
  for (const line of sizeLines) {
    const match = /^(\d{1,15}) \.\/([^\\]+)$/.exec(line)
    if (!match?.[1] || !match[2] || sizes.has(match[2])) return null
    sizes.set(match[2], Number(match[1]))
  }
  const files: WorkspaceManifest["files"] = []
  for (const line of hashLines) {
    const match = /^([a-f0-9]{64}) {2}\.\/([^\\]+)$/.exec(line)
    const size = match?.[2] === undefined ? undefined : sizes.get(match[2])
    if (!match?.[1] || !match[2] || size === undefined) return null
    files.push({ path: match[2], size, sha256: match[1] })
  }
  return files.length === sizes.size ? files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : null
}

export function createManagedSandbox(options: ManagedSandboxOptions) {
  const { provider, blobs, scope } = options
  const limits = options.limits ?? MANAGED_WORKSPACE_LIMITS
  const queues = new Map<string, Promise<unknown>>()
  const unsaved = new Set<string>()

  function serialize<T>(workspace: string, work: () => Promise<T>): Promise<T> {
    const next = (queues.get(workspace) ?? Promise.resolve()).then(work)
    const settled = next.catch(() => undefined)
    queues.set(workspace, settled)
    void settled.then(() => { if (queues.get(workspace) === settled) queues.delete(workspace) })
    return next
  }

  function spec(workspace: string): SandboxSpec {
    return {
      idempotencyKey: sandboxName(scope, "cloud-chat", workspace),
      image: provider.currentImage(),
      labels: { [SCOPE_LABEL]: scope },
      env: {}, storage: [], exposePorts: [],
      lifecycle: { autoStopMinutes: 15 },
    }
  }

  async function readManifest(workspace: string): Promise<WorkspaceManifest | null> {
    const bytes = await blobs.get(manifestKey(workspace))
    if (!bytes) return null
    let stored: unknown = null
    try { stored = JSON.parse(new TextDecoder().decode(bytes)) } catch {}
    const parsed = manifestSchema.safeParse(stored)
    if (!parsed.success || parsed.data.workspace !== workspace) {
      throw new ManagedSandboxFailure(409, "workspace_unavailable", "The saved Cloud sandbox files could not be read. Nothing ran.")
    }
    return parsed.data
  }

  async function hydrate(handle: SandboxHandle, workspace: string, manifest: WorkspaceManifest | null) {
    const { run, files } = withBlocks(provider, ["run", "files"], "The Cloud sandbox")
    const generation = String(manifest?.generation ?? 0)
    if (await files.stat(handle, marker, transferTimeout)
      && new TextDecoder().decode(await files.read(handle, marker, transferTimeout)) === generation) return
    unsaved.delete(workspace)
    if (manifest) {
      const archive = await blobs.get(manifest.archive.key)
      if (!archive || digest(archive) !== manifest.archive.sha256) {
        throw new ManagedSandboxFailure(409, "workspace_unavailable", "The saved Cloud sandbox files could not be loaded. Nothing ran.")
      }
      await files.write(handle, incoming, archive, transferTimeout)
    }
    const restored = await run(handle, { command: restoreScript(Boolean(manifest)), ...transferTimeout })
    if (restored.exitCode !== 0) throw new Error("The workspace could not be restored into the sandbox")
    await files.write(handle, marker, encoder.encode(generation), transferTimeout)
  }

  async function flush(handle: SandboxHandle, workspace: string, manifest: WorkspaceManifest | null) {
    const { run, files } = withBlocks(provider, ["run", "files"], "The Cloud sandbox")
    const notSaved = (code: string, reason: string) => new ManagedSandboxFailure(409, code,
      `${reason} The change ran in the Cloud sandbox but was not saved and can be lost.`)
    if (manifest) {
      const current = await run(handle, { command: fingerprintScript, ...transferTimeout })
      if (current.exitCode === 0 && current.stdout.startsWith(`${manifest.fingerprint} `)) return
    }
    const packed = await run(handle, { command: packScript(limits), ...transferTimeout })
    if (packed.exitCode === tooManyFiles) throw notSaved("workspace_too_many_files", `${MANAGED_FOLDER} holds more than ${limits.maxFiles} files. Remove some and try again.`)
    if (packed.exitCode === tooManyBytes) throw notSaved("workspace_too_large", `${MANAGED_FOLDER} holds more than ${megabytes(limits.maxBytes)} MB. Remove some files and try again.`)
    const sums = /^([a-f0-9]{64}) ([a-f0-9]{64})\n$/.exec(packed.stdout)
    if (packed.exitCode !== 0 || !sums?.[1] || !sums[2]) throw notSaved("workspace_not_saved", `${MANAGED_FOLDER} could not be saved.`)
    const [, fingerprint, archiveSha] = sums
    if (manifest?.fingerprint === fingerprint) return
    const entries = parseListing(await files.read(handle, listing, transferTimeout))
    if (!entries) throw notSaved("workspace_file_name", `A file name in ${MANAGED_FOLDER} has a line break, a backslash or text that is not UTF-8. Rename it and try again.`)
    const archive = await files.read(handle, outgoing, transferTimeout)
    if (digest(archive) !== archiveSha) throw notSaved("workspace_not_saved", `${MANAGED_FOLDER} changed while it was being saved. Try again.`)
    const generation = (manifest?.generation ?? 0) + 1
    const next: WorkspaceManifest = {
      version: 1, workspace, generation, fingerprint,
      archive: { key: archiveKey(workspace, generation), size: archive.byteLength, sha256: archiveSha },
      files: entries, savedAt: new Date().toISOString(),
    }
    await blobs.put(next.archive.key, archive)
    await blobs.put(manifestKey(workspace), encoder.encode(JSON.stringify(next)))
    await files.write(handle, marker, encoder.encode(String(generation)), transferTimeout)
    if (manifest) await blobs.delete(manifest.archive.key)
  }

  const assertWorkspace = (workspace: string) => {
    if (!workspacePattern.test(workspace)) throw new Error("A workspace key is one to four path segments of letters, digits, _ and -.")
  }

  async function storedFile(workspace: string, name: string, maxBytes: number) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const manifest = await readManifest(workspace)
      const entry = manifest?.files.find(file => file.path === name)
      if (!manifest || !entry) throw missingSandboxFile()
      if (entry.size > maxBytes) throw sandboxFileTooLarge(maxBytes)
      const archive = await blobs.get(manifest.archive.key)
      if (!archive || digest(archive) !== manifest.archive.sha256) continue
      const tar = await unpack(archive, { maxOutputLength: limits.maxBytes + limits.maxFiles * 4096 + 1024 * 1024 }).catch(() => null)
      const bytes = tar && readArchivedFile(tar, name)
      if (bytes && digest(bytes) === entry.sha256) return bytes
      break
    }
    throw new ManagedSandboxFailure(409, "workspace_unavailable", "The saved Cloud sandbox files could not be read. Try again.")
  }

  async function guestFile(workspace: string, path: string, maxBytes: number) {
    const { files } = withBlocks(provider, ["files"], "The Cloud sandbox")
    let handle: SandboxHandle
    try {
      handle = await ensureRunning(provider, spec(workspace), startTimeout)
      await hydrate(handle, workspace, await readManifest(workspace))
    } catch (error) {
      if (error instanceof ManagedSandboxFailure) throw error
      throw new ManagedSandboxFailure(409, "sandbox_unavailable", "The Cloud sandbox could not start, so this file could not be opened.")
    }
    const found = await files.stat(handle, path, transferTimeout).catch(() => null)
    if (found?.kind !== "file") throw missingSandboxFile()
    if (found.size > maxBytes) throw sandboxFileTooLarge(maxBytes)
    const bytes = await files.read(handle, path, transferTimeout).catch(() => null)
    if (!bytes) throw missingSandboxFile()
    if (bytes.byteLength > maxBytes) throw sandboxFileTooLarge(maxBytes)
    return new Uint8Array(bytes)
  }

  return {
    async readFile(input: { workspace: string; path: string; maxBytes?: number }) {
      const { workspace, path } = input
      assertWorkspace(workspace)
      const maxBytes = input.maxBytes ?? MANAGED_FILE_OPEN_LIMIT
      if (!path.startsWith(`${MANAGED_FOLDER}/`)) throw new ManagedSandboxFailure(403, "file_not_shared", "That file is outside the folder shared with this chat.")
      if (!unsaved.has(workspace)) return storedFile(workspace, path.slice(MANAGED_FOLDER.length + 1), maxBytes)
      return serialize(workspace, () => unsaved.has(workspace)
        ? guestFile(workspace, path, maxBytes)
        : storedFile(workspace, path.slice(MANAGED_FOLDER.length + 1), maxBytes))
    },
    execute(input: { workspace: string; call: ComputerToolCall; signal?: AbortSignal }): Promise<SandboxExecutionResult> {
      const { workspace, call } = input
      assertWorkspace(workspace)
      const signal = input.signal ?? new AbortController().signal
      const canceled = () => new ManagedSandboxFailure(409, "computer_canceled", "The Computer call was canceled before it ran.")
      return serialize(workspace, async () => {
        if (signal.aborted) throw canceled()
        let manifest: WorkspaceManifest | null
        let handle: SandboxHandle
        try {
          manifest = await readManifest(workspace)
          handle = await ensureRunning(provider, spec(workspace), startTimeout)
          await hydrate(handle, workspace, manifest)
        } catch (error) {
          if (error instanceof ManagedSandboxFailure) throw error
          throw new ManagedSandboxFailure(409, "sandbox_unavailable", "The Cloud sandbox could not start. Nothing ran.")
        }
        if (signal.aborted) throw canceled()
        let result: ToolHostResult
        try {
          const host = options.createToolHost({
            provider, acquire: async () => handle, cwd: MANAGED_FOLDER,
            onJobFinished: () => serialize(workspace, async () => {
              if ((await provider.inspect(handle)).state !== "running") return
              const latest = await readManifest(workspace)
              const { files } = withBlocks(provider, ["files"], "The Cloud sandbox")
              const generation = new TextDecoder().decode(await files.read(handle, marker, transferTimeout))
              if (generation !== String(latest?.generation ?? 0)) return
              unsaved.add(workspace)
              await flush(handle, workspace, latest)
              unsaved.delete(workspace)
            }),
          })
          result = await host.execute(call.tool, call.input, { sessionID: "", signal })
        } catch (error) {
          if (options.isToolFailure(error) && error instanceof Error) throw new ManagedSandboxFailure(409, "tool_failed", error.message.slice(0, 300))
          throw new ManagedSandboxFailure(409, "sandbox_operation_failed", "The Cloud sandbox couldn't finish the operation; check the file or folder before trying it again.")
        }
        if (mutating.has(call.tool)) {
          unsaved.add(workspace)
          try {
            await flush(handle, workspace, manifest)
          } catch (error) {
            if (error instanceof ManagedSandboxFailure) throw error
            throw new ManagedSandboxFailure(409, "workspace_not_saved", "The change ran in the Cloud sandbox but its save could not be confirmed and can be lost.")
          }
          unsaved.delete(workspace)
        }
        return sandboxExecutionResult(call.tool, result.content.map(part => part.text).join("\n"), result.metadata)
      })
    },
  }
}

export type ManagedSandbox = ReturnType<typeof createManagedSandbox>

let configured: ManagedSandbox | null = null

export function configureManagedSandbox(next: ManagedSandbox | null) {
  configured = next
}

export function configuredManagedSandbox() {
  return configured
}
