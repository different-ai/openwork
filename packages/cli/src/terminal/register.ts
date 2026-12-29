import { randomUUID } from "node:crypto"
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { isIPv4 } from "node:net"
import { release } from "node:os"
import { dirname, join } from "node:path"
import cliPackage from "../../package.json" with { type: "json" }
import { ApiError, authHeaders } from "../api.ts"
import { storePath, type Session } from "../config.ts"
import { CliError, type Io } from "../io.ts"
import { field, items, optionalText } from "../json.ts"

const REQUEST_TIMEOUT_MS = 10_000
const TOKEN_RENEWAL_MARGIN_MS = 60_000
const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const DEVICE_ID = /^rdv_[0-7][0-9a-hjkmnp-tv-z]{25}$/u

type SourceConsent = { from: string; confirm: (name: string, id: string) => Promise<boolean> }

function readInstallId(path: string): string {
  const id = readFileSync(path, "utf8").trim()
  if (!INSTALL_ID.test(id)) throw new CliError("invalid_install_id", "The saved computer terminal installation ID is invalid.")
  return id
}

function terminalInstallId(io: Io): string {
  const directory = dirname(storePath(io))
  const path = join(directory, "terminal-install-id")
  try {
    return readInstallId(path)
  } catch (error) {
    if (field(error, "code") !== "ENOENT") throw error
  }

  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const temporary = `${path}.${id}`
  writeFileSync(temporary, `${id}\n`, { flag: "wx", mode: 0o600 })
  try {
    linkSync(temporary, path)
    return id
  } catch (error) {
    if (field(error, "code") !== "EEXIST") throw error
    return readInstallId(path)
  } finally {
    unlinkSync(temporary)
  }
}

function terminalBaseUrl(value: string): URL {
  const url = URL.parse(value)
  const host = url?.hostname ?? ""
  const loopback = host === "localhost" || host === "[::1]" || (isIPv4(host) && host.startsWith("127."))
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    || url.username || url.password || url.href.includes("?") || url.href.includes("#")) {
    throw new CliError("invalid_api_url", "Use a Den HTTPS address or a local loopback HTTP address without credentials, a query, or a fragment.")
  }
  return url
}

function invalidResponse(status = 200): ApiError {
  return new ApiError(status, { error: "unexpected_response", message: "Den returned an invalid computer terminal response." })
}

export function terminalTransport(io: Io, address: string) {
  const url = terminalBaseUrl(address)
  const baseUrl = `${url.origin}${url.pathname.replace(/\/+$/, "")}`
  async function send(path: string, headers: Record<string, string>, options: {
    method?: "GET" | "POST" | "PUT" | "PATCH"; body?: unknown; signal?: AbortSignal
  } = {}): Promise<unknown> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    const networkFailure = () => {
      signal.throwIfAborted()
      throw new CliError("network_error", "Could not reach Den for the computer terminal.")
    }
    signal.throwIfAborted()
    let response: Response
    try {
      response = await io.fetch(`${baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: { accept: "application/json", "content-type": "application/json", origin: url.origin, ...headers },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "manual",
        cache: "no-store",
        signal,
      })
    } catch {
      return networkFailure()
    }
    signal.throwIfAborted()
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      const message = response.status === 401
        ? "Den rejected the credentials for this computer terminal. Sign in again before sharing."
        : `Den refused the computer terminal request (HTTP ${response.status}).`
      throw new ApiError(response.status, { message })
    }
    const text = await response.text().catch(networkFailure)
    signal.throwIfAborted()
    try {
      return JSON.parse(text)
    } catch {
      throw invalidResponse(response.status)
    }
  }

  return { baseUrl, send }
}

type Desktop = { id: string; name: string; online: boolean; canRename: boolean }

export function ownedDesktops(response: unknown): Desktop[] {
  return items(response, "devices").flatMap(device => {
    const name = optionalText(device, "label")
    const id = optionalText(device, "id")
    if (field(device, "kind") !== "desktop" || field(device, "provider") !== "openwork_desktop"
      || field(device, "access") !== "mine" || field(device, "disconnectedAt") !== null
      || !name?.trim() || name.length > 120 || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name)
      || !id || id.length !== 30 || !DEVICE_ID.test(id)) return []
    return [{ id, name, online: field(device, "availability") === "online", canRename: field(device, "canRename") === true }]
  })
}

export function resolveDesktop(devices: Desktop[], from: string) {
  const exact = devices.find(d => d.id === from)
  if (exact) return exact
  const matches = DEVICE_ID.test(from) ? [] : devices.filter(d => d.name.toLowerCase() === from.toLowerCase())
  const online = matches.filter(d => d.online)
  const candidates = online.length ? online : matches
  if (candidates.length === 1 && candidates[0]) return candidates[0]
  const choices = (matches.length ? matches : devices).map(d => `${JSON.stringify(d.name)} (${d.online ? "online" : "offline"}, ${d.id})`)
  throw new CliError("unknown_source", `Choose a connected desktop you own by its exact name or ID. ${choices.join(", ") || "Sign in to OpenWork Desktop first."}`)
}

export async function registerComputerHost(io: Io, session: Session, label: string, mode: "terminal" | "target",
  consent?: SourceConsent) {
  const { baseUrl, send } = terminalTransport(io, session.baseUrl)
  if (session.auth.kind !== "token" || !session.auth.value.trim()) {
    throw new CliError("not_signed_in", "Run `openwork auth login` before sharing a terminal.")
  }
  const platform = process.platform
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") {
    throw new CliError("unsupported_platform", "Computer terminals require macOS, Windows, or Linux.")
  }
  label = label.trim()
  if (!label || label.length > 80) throw new CliError("usage", "Use a computer name between 1 and 80 characters.")

  async function enabledOrganization(headers: Record<string, string>, expectedOrgId: string | null, signal?: AbortSignal): Promise<string> {
    const context = await send("/v1/org?view=settings", headers, { signal })
    const orgId = optionalText(field(context, "organization"), "id")
    if (!orgId || (expectedOrgId && orgId !== expectedOrgId)) throw invalidResponse()
    const features = field(context, "features")
    if (field(features, "computers") !== true || field(features, "computerTerminals") !== true) {
      if (mode === "target") throw new CliError("target_disabled", "Chat targets are not enabled for this organization.")
      throw new ApiError(404, { error: "computer_terminals_disabled", message: "Computer terminals are not enabled for this organization." })
    }
    if (mode === "target" && platform === "win32" && field(features, "windowsLocalSandbox") !== true) {
      throw new CliError("sandbox_disabled", "Your organization must enable the Windows sandbox for this computer.")
    }
    return orgId
  }

  const headers = authHeaders(session)
  const orgId = await enabledOrganization(headers, session.orgId)
  headers["x-openwork-org-id"] = orgId
  if (mode === "target" && !consent) throw new CliError("consent_required", "Choose the computer that can use this target.")
  let sourceId: string | undefined
  if (consent) {
    const { name, id } = resolveDesktop(ownedDesktops(await send("/v1/remote-devices", headers)), consent.from)
    sourceId = id
    if (!await consent.confirm(name, sourceId)) throw new CliError("aborted", "Computer sharing was not started.")
  }
  const installId = terminalInstallId(io)
  const appVersion = cliPackage.version
  const registration = {
    runnerId: installId, protocolVersion: 1, supportedExecutionTargets: ["desktop"],
    capabilities: mode === "target" ? ["computer_shell_v1"] : [], appVersion, platform, concurrency: 1,
  }
  const report = { installId, label, platform, appVersion, osVersion: release(), arch: process.arch }

  async function mint(signal?: AbortSignal) {
    const response = await send("/v1/session-runners/token", headers, { method: "POST", body: registration, signal })
    const token = optionalText(response, "token")
    const expiresAt = field(response, "expiresAt")
    const now = Date.now()
    if (!token || /\s/.test(token) || typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= now) {
      throw invalidResponse()
    }
    return { token, renewAt: expiresAt - Math.min(TOKEN_RENEWAL_MARGIN_MS, (expiresAt - now) / 2) }
  }

  async function reportPresence(signal?: AbortSignal) {
    const response = await send("/v1/remote-devices/this-computer", headers, { method: "PUT", body: report, signal })
    const computerId = optionalText(field(response, "device"), "id")
    const seconds = field(response, "reportAfterSeconds")
    if (!computerId || typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) throw invalidResponse()
    return { computerId, refreshAt: Date.now() + seconds * 1000 }
  }

  let runner = await mint()
  let presence = await reportPresence()
  if (mode === "terminal" && sourceId === presence.computerId) {
    throw new CliError("invalid_source", "Choose another desktop as the source. This computer cannot run its own chats through terminal sharing.")
  }
  async function refresh(signal: AbortSignal) {
    if (Date.now() >= runner.renewAt) {
      await enabledOrganization(headers, orgId, signal)
      runner = await mint(signal)
    }
    if (Date.now() >= presence.refreshAt) {
      const refreshed = await reportPresence(signal)
      if (refreshed.computerId !== presence.computerId) throw invalidResponse()
      presence = refreshed
    }
    return { baseUrl, token: runner.token }
  }
  return {
    sourceId,
    refresh,
    async verify(signal: AbortSignal) {
      await enabledOrganization(headers, orgId, signal)
      return send("/v1/me/desktop-config", { ...headers, "X-OpenWork-Sandbox-Only": "1" }, { signal })
    },
    async request(body: unknown, signal: AbortSignal) {
      const chat = field(body, "chat")
      if (chat !== undefined && (mode !== "terminal" || !sourceId || field(chat, "sourceId") !== sourceId)) {
        throw new ApiError(403, { message: "Native shell access was not approved for this source desktop." })
      }
      if (field(body, "stop") !== true) await refresh(signal)
      const response = await send("/v1/computer-terminals/host", { authorization: `Bearer ${runner.token}`, "X-OpenWork-Native-Jobs": "2" }, { method: "POST", body, signal })
      if (field(response, "computerId") !== presence.computerId) throw invalidResponse()
      return response
    },
  }
}

export async function registerTerminalHost(
  io: Io, session: Session, label: string, consent?: SourceConsent,
): Promise<{ sourceId?: string; request(body: unknown, signal: AbortSignal): Promise<unknown> }> {
  const { request, sourceId } = await registerComputerHost(io, session, label, "terminal", consent)
  return { request, sourceId }
}
