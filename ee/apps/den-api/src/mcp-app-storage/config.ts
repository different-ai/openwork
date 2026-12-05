import os from "node:os"
import path from "node:path"
import { z } from "zod"

export const ARTIFACT_STORAGE_DEFAULT_MAX_BYTES = 20 * 1024 * 1024
export const ARTIFACT_STORAGE_DEFAULT_MAX_ROWS = 10_000

type HttpStorageConfig<Kind extends "celld" | "workerd"> = { kind: Kind; url: string; token: string }
export type ArtifactStorageBackendConfig = HttpStorageConfig<"celld" | "workerd"> | { kind: "local"; directory: string }

export type ArtifactStorageConfig = {
  backend: ArtifactStorageBackendConfig | null
  workerd?: HttpStorageConfig<"workerd"> & { since: Date }
  unavailableReason?: string
  maxBytes: number
  maxRows: number
}

function trimmed(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text ? text : undefined
}

function positiveInteger(name: string, value: string | undefined, fallback: number, max: number): number {
  const text = trimmed(value)
  if (!text) return fallback
  const parsed = Number(text)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw new Error(`${name} must be a whole number between 1 and ${max}.`)
  return parsed
}

function cellSetting(suffix: "URL" | "TOKEN", current: string | undefined, legacy: string | undefined) {
  const name = `DEN_ARTIFACT_STORAGE_CELL_${suffix}`
  const oldName = `DEN_ARTIFACT_STORAGE_CELLD_${suffix}`
  const value = trimmed(current)
  const oldValue = trimmed(legacy)
  if (value && oldValue && value !== oldValue) throw new Error(`${name} and ${oldName} must match when both are set.`)
  return { name: !value && oldValue ? oldName : name, value: value ?? oldValue }
}

function httpHost<Kind extends "celld" | "workerd">(kind: Kind, url: string, token: string, urlName: string, tokenName: string): HttpStorageConfig<Kind> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${urlName} must be an absolute http or https URL.`)
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`${urlName} must be an absolute http or https URL.`)
  if (parsed.username || parsed.password || /[?#]/u.test(parsed.href)) {
    throw new Error(`${urlName} must not contain credentials, a query string, or a fragment.`)
  }
  if (token.length < 24) throw new Error(`${tokenName} must contain at least 24 characters.`)
  return { kind, url: parsed.toString().replace(/\/+$/u, ""), token }
}

export function resolveArtifactStorageConfig(input: {
  cellUrl?: string
  cellToken?: string
  workerdUrl?: string
  workerdToken?: string
  workerdSince?: string
  backend: string | undefined
  localDir: string | undefined
  celldUrl: string | undefined
  celldToken: string | undefined
  maxBytes: string | undefined
  maxRows: string | undefined
  devMode: boolean
}): ArtifactStorageConfig {
  const url = trimmed(input.workerdUrl)
  const token = trimmed(input.workerdToken)
  const since = trimmed(input.workerdSince)
  let workerd: ArtifactStorageConfig["workerd"]
  if (url || token || since) {
    if (!url || !token || !since) throw new Error("DEN_ARTIFACT_STORAGE_WORKERD_URL, DEN_ARTIFACT_STORAGE_WORKERD_TOKEN and DEN_ARTIFACT_STORAGE_WORKERD_SINCE must be set together.")
    if (!z.iso.datetime({ offset: true }).safeParse(since).success) throw new Error("DEN_ARTIFACT_STORAGE_WORKERD_SINCE must be an ISO 8601 instant with Z or an explicit offset.")
    workerd = { ...httpHost("workerd", url, token, "DEN_ARTIFACT_STORAGE_WORKERD_URL", "DEN_ARTIFACT_STORAGE_WORKERD_TOKEN"), since: new Date(since) }
  }
  const settings = {
    workerd,
    maxBytes: positiveInteger("DEN_ARTIFACT_STORAGE_MAX_BYTES", input.maxBytes, ARTIFACT_STORAGE_DEFAULT_MAX_BYTES, 1024 * 1024 * 1024),
    maxRows: positiveInteger("DEN_ARTIFACT_STORAGE_MAX_ROWS", input.maxRows, ARTIFACT_STORAGE_DEFAULT_MAX_ROWS, 1_000_000),
  }
  const primaryUrl = cellSetting("URL", input.cellUrl, input.celldUrl)
  const primaryToken = cellSetting("TOKEN", input.cellToken, input.celldToken)
  const kind = trimmed(input.backend)?.toLowerCase()
  if (workerd && !input.devMode && (kind === undefined || kind === "local")) {
    throw new Error("A workerd artifact storage host requires an available primary backend. Set DEN_ARTIFACT_STORAGE_BACKEND=celld.")
  }
  const localDirectory = () => path.resolve(trimmed(input.localDir) ?? path.join(os.tmpdir(), "openwork-den-artifact-storage"))
  if (kind === undefined) {
    return input.devMode
      ? { backend: { kind: "local", directory: localDirectory() }, ...settings }
      : { backend: null, unavailableReason: "DEN_ARTIFACT_STORAGE_BACKEND is not set.", ...settings }
  }
  if (kind === "celld") {
    if (!primaryUrl.value || !primaryToken.value) throw new Error(`DEN_ARTIFACT_STORAGE_BACKEND=celld needs ${primaryUrl.name} and ${primaryToken.name}.`)
    const backend = httpHost("celld", primaryUrl.value, primaryToken.value, primaryUrl.name, primaryToken.name)
    if (backend.url === workerd?.url) throw new Error(`DEN_ARTIFACT_STORAGE_WORKERD_URL must differ from ${primaryUrl.name}.`)
    return { backend, ...settings }
  }
  if (kind === "local") {
    if (!input.devMode) {
      return {
        backend: null,
        unavailableReason: "DEN_ARTIFACT_STORAGE_BACKEND=local keeps data on one Den's disk, so it is refused outside dev mode. Use celld instead.",
        ...settings,
      }
    }
    return { backend: { kind: "local", directory: localDirectory() }, ...settings }
  }
  throw new Error("DEN_ARTIFACT_STORAGE_BACKEND must be celld or local.")
}
