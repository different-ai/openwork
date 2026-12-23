import { readFile } from "node:fs/promises"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, openSession, withRecentSignIn, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, optionalText } from "../json.ts"
import { emit } from "../output.ts"
import { outputScrubber } from "../scrub.ts"

const PATH = "/v1/org/sandbox-link"
const KEY_HELP = "Supply the project key with --prompt-key, read it from a file with --file <path>, or pipe it in."
const ADDRESS_HELP = "That address is not allowed. Use an approved HTTPS address without a username, password, or anything after ? or #."
const BUILTIN_SERVER = "on OpenWork's servers"
const DEPLOYMENT_SERVER = "on the deployment's server"

const USE_LABELS = {
  workbot_computer: "Workbot computers",
  agent_computer: "Agent, Slack assistant and Automation computers",
  cloud_computer: "Cloud computers and OpenWork Web",
  registered_tool: "Tools on registered cloud computers",
}

const PROBLEMS: Readonly<Record<string, string>> = {
  address_not_allowed: ADDRESS_HELP,
  unreachable: "OpenWork could not reach your server. Check the address and try again.",
  key_rejected: "The server rejected the key. Check that it is still active or supply a new project key.",
  operator_key: "That key is for a server operator. Use a key created for the project instead.",
  wrong_project: "The key belongs to a different project. Check the project you entered or supply a key for it.",
  missing_scopes: "The key is missing permissions. Use a project key that can read, change, and run commands on computers.",
  template_not_found: "The server could not find that template. Check the template name and make sure it is available in the project.",
  no_ready_pool: "No computers are ready for that template. Ask the server admin to make a compatible group of computers available.",
}

export type SandboxLinkFlags = {
  project?: string
  template?: string
  portMode?: string
  serverVersion?: string
  promptKey?: boolean
}

type SandboxLinkContext = Context & { flags: SandboxLinkFlags }
type LinkSettings = {
  url: string
  projectId: string
  template: string
  portMode?: "native" | "gateway"
  contractCommit?: string | null
}
type LinkInput = LinkSettings & { apiKey?: string }
type SandboxLink = Required<LinkSettings> & { hasApiKey: boolean; updatedAt: string | null }
type SandboxUse = keyof typeof USE_LABELS
type UseStatus = {
  use: SandboxUse
  backend: "differently" | "builtin"
  reason: null | "not_configured" | "not_supported" | "feature_off"
  missing: string[]
}
type LinkView = {
  link: SandboxLink | null
  source: "organization" | "deployment" | "none"
  managedBy: "admin" | "config" | null
  editable: boolean
  uses: UseStatus[]
}
type Method = "GET" | "PUT" | "POST" | "DELETE"

function noPositionals(context: Context): void {
  if (context.args.length) throw new CliError("usage", "This command takes options only. Never put the project key on the command line.")
}

async function personSession(context: Context): Promise<Session> {
  if (context.io.env.OPENWORK_API_KEY?.trim()) {
    throw new CliError("person_session_required", "The sandbox link requires your own sign-in. Unset OPENWORK_API_KEY and run `openwork auth login`.")
  }
  return openSession(context)
}

async function request(context: Context, session: Session, method: Method, body?: LinkInput): Promise<unknown> {
  const path = method === "POST" ? `${PATH}/test` : PATH
  try {
    return await withRecentSignIn(context, session, (current) => api(context.io, current, method, path, body))
  } catch (error) {
    if (!(error instanceof ApiError)) {
      if (error instanceof CliError) throw new CliError(error.code, error.message)
      throw error
    }
    if (error.code === "feature_disabled") {
      throw new CliError(error.code, "The sandbox link is not turned on for this organization.")
    }
    if (error.needsRecentSignIn) {
      throw new CliError("recent_sign_in_required", "Sign in again with `openwork auth login --force`, then try again.")
    }
    if (error.status === 403) {
      throw new CliError("forbidden", method === "GET"
        ? "You do not have permission to view the sandbox link. Ask an admin for View team computers."
        : "You do not have permission to manage the sandbox link. Ask an admin for Edit organization settings.")
    }
    if (error.code === "managed_by_config") {
      throw new CliError(error.code, "Your organization's configuration files manage the sandbox link. Change it there with `openwork config`.")
    }
    if (error.code === "api_key_required") {
      throw new CliError(error.code, `A project key is required for this address. ${KEY_HELP}`)
    }
    if (error.code === "address_not_allowed") throw new CliError(error.code, ADDRESS_HELP)
    if (error.code === "invalid_request") throw new CliError(error.code, "Check the sandbox link settings and try again.")
    if (error.code === "secure_entry_required") {
      throw new CliError(error.code, "Enter the project key in the sandbox link settings in OpenWork, then try again without supplying it here.")
    }
    if (error.code === "rate_limited") {
      const seconds = field(error.details, "retryAfterSeconds")
      const wait = typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
        ? `Wait ${Math.ceil(seconds)} ${Math.ceil(seconds) === 1 ? "second" : "seconds"}, then try again.`
        : "Wait a moment, then try again."
      throw new CliError(error.code, `Your organization has run too many sandbox link tests. ${wait}`)
    }
    throw new CliError("connection_request_failed", "OpenWork could not complete the request. Try again.")
  }
}

function unexpectedResponse(): CliError {
  return new CliError("unexpected_response", "OpenWork did not return the expected sandbox link information. Try again.")
}

function booleanField(value: unknown, name: string): boolean {
  const result = field(value, name)
  if (typeof result !== "boolean") throw unexpectedResponse()
  return result
}

function savedLink(value: unknown): SandboxLink | null {
  if (value === null) return null
  const url = optionalText(value, "url")
  const projectId = optionalText(value, "projectId")
  const template = optionalText(value, "template")
  const portMode = field(value, "portMode")
  const contractCommit = field(value, "contractCommit")
  const updatedAt = field(value, "updatedAt")
  if (!url || !projectId || !template || (portMode !== "native" && portMode !== "gateway")
    || (typeof contractCommit !== "string" && contractCommit !== null)
    || (typeof updatedAt !== "string" && updatedAt !== null)) throw unexpectedResponse()
  return { url, projectId, template, portMode, contractCommit, hasApiKey: booleanField(value, "hasApiKey"), updatedAt }
}

function isSandboxUse(value: unknown): value is SandboxUse {
  return typeof value === "string" && Object.hasOwn(USE_LABELS, value)
}

function useStatus(value: unknown): UseStatus {
  const use = field(value, "use")
  const backend = field(value, "backend")
  const reason = field(value, "reason")
  const missing = field(value, "missing")
  if (!isSandboxUse(use) || (backend !== "builtin" && backend !== "differently")
    || (reason !== null && reason !== "not_configured" && reason !== "not_supported" && reason !== "feature_off")
    || !Array.isArray(missing) || !missing.every((item) => typeof item === "string")) throw unexpectedResponse()
  return { use, backend, reason, missing }
}

function linkView(answer: unknown): LinkView {
  const link = savedLink(field(answer, "link"))
  const source = field(answer, "source")
  const managedBy = field(answer, "managedBy")
  const uses = field(answer, "uses")
  if ((source !== "organization" && source !== "deployment" && source !== "none")
    || (managedBy !== "admin" && managedBy !== "config" && managedBy !== null)
    || (source === "organization" && (!link || managedBy === null))
    || !Array.isArray(uses)) throw unexpectedResponse()
  return { link, source, managedBy, editable: booleanField(answer, "editable"), uses: uses.map(useStatus) }
}

function useDestination(source: LinkView["source"], status: UseStatus): string {
  if (status.backend === "differently") return source === "deployment" ? DEPLOYMENT_SERVER : "on your server"
  if (status.reason === "feature_off") return `${BUILTIN_SERVER} because it is turned off for this organization`
  if (status.reason === "not_supported") return `${BUILTIN_SERVER} because it is not available on your own server yet`
  return BUILTIN_SERVER
}

function describeView({ link, source, managedBy, uses }: LinkView): string {
  const lines = source === "organization" ? [
    "This is your organization's own sandbox link.",
    managedBy === "config" ? "Managed by your organization's configuration files." : "Managed by an admin.",
  ] : [source === "deployment" ? "This organization inherits the sandbox link the deployment sets by default for every organization." : "No sandbox link is set."]
  if (link) lines.push(
    `Address: ${link.url}`,
    `Project: ${link.projectId}`,
    `Template: ${link.template}`,
    `Browser link mode: ${link.portMode}`,
    `Server version: ${link.contractCommit ?? "not set"}`,
    `Project key saved: ${link.hasApiKey ? "yes" : "no"}`,
  )
  return [...lines, ...uses.map((status) => `${USE_LABELS[status.use]}: ${useDestination(source, status)}.`)].join("\n")
}

function testResult(answer: unknown) {
  const problem = field(answer, "problem")
  if (problem !== null && (typeof problem !== "string" || !Object.hasOwn(PROBLEMS, problem))) throw unexpectedResponse()
  const ok = booleanField(answer, "ok")
  if (ok !== (problem === null)) throw unexpectedResponse()
  return {
    ok, problem,
    reachable: booleanField(answer, "reachable"),
    keyAccepted: booleanField(answer, "keyAccepted"),
    projectKey: booleanField(answer, "projectKey"),
    projectMatches: booleanField(answer, "projectMatches"),
    hasScopes: booleanField(answer, "hasScopes"),
    templateFound: booleanField(answer, "templateFound"),
    poolReady: booleanField(answer, "poolReady"),
  }
}

function linkFlags(context: SandboxLinkContext): Partial<LinkSettings> {
  const { url, project, template, portMode, serverVersion } = context.flags
  if (portMode !== undefined && portMode !== "native" && portMode !== "gateway") {
    throw new CliError("usage", "Choose native or gateway for --port-mode.")
  }
  const contractCommit = serverVersion?.trim().toLowerCase()
  if (contractCommit !== undefined && !/^[0-9a-f]{40}$/.test(contractCommit)) {
    throw new CliError("usage", "Enter a server version with exactly 40 hexadecimal characters.")
  }
  return { url: url?.trim(), projectId: project?.trim(), template: template?.trim(), portMode, contractCommit }
}

async function readKey(context: SandboxLinkContext): Promise<string | undefined> {
  const { file, promptKey } = context.flags
  let raw: string
  if (file !== undefined) {
    try {
      raw = await readFile(file, "utf8")
    } catch {
      throw new CliError("file_read_failed", "Could not read the project key file. Check the path and permissions.")
    }
  } else if (promptKey) {
    if (!context.io.interactive) throw new CliError("usage", "The hidden key prompt needs a terminal. Use --file <path> or pipe in the project key instead.")
    raw = await context.io.hidden("Project key (hidden): ")
  } else {
    raw = (await context.io.piped()) ?? ""
    if (!raw.trim()) return undefined
  }
  const key = raw.trim()
  if (key.length < 4) throw new CliError("invalid_secret", "The project key must have at least 4 characters.")
  return key
}

async function submit(context: SandboxLinkContext, session: Session, method: "PUT" | "POST", body: LinkInput): Promise<number | void> {
  const { file, promptKey } = context.flags
  if (file !== undefined && promptKey) throw new CliError("usage", "Pass either --file or --prompt-key, not both.")
  const path = method === "POST" ? `${PATH}/test` : PATH
  if (dryRun(context, method, path, { ...body, ...(file !== undefined || promptKey ? { apiKey: "[redacted]" } : {}) })) return
  const apiKey = await readKey(context)
  const redact = (value: string) => {
    if (apiKey === undefined) return value
    const scrubber = outputScrubber([apiKey])
    return scrubber.push(value) + scrubber.end()
  }
  const io = {
    ...context.io,
    out: (value: string) => context.io.out(redact(value)),
    err: (value: string) => context.io.err(redact(value)),
  }
  try {
    const answer = await request({ ...context, io }, session, method, { ...body, ...(apiKey === undefined ? {} : { apiKey }) })
    if (method === "PUT") {
      const view = linkView(answer)
      if (view.source !== "organization") throw unexpectedResponse()
      emit(io, context.json, view, "Saved the sandbox link.")
      return
    }
    const result = testResult(answer)
    const message = result.problem === null ? "The sandbox link works." : PROBLEMS[result.problem]
    if (!message) throw unexpectedResponse()
    emit(io, context.json, { ...result, message }, message)
    return result.ok ? 0 : 1
  } catch (error) {
    if (error instanceof Error) {
      throw new CliError(error instanceof CliError ? redact(error.code) : "unexpected_error", redact(error.message))
    }
    throw unexpectedResponse()
  }
}

export async function show(context: Context): Promise<void> {
  noPositionals(context)
  const session = await personSession(context)
  const view = linkView(await request(context, session, "GET"))
  emit(context.io, context.json, view, describeView(view))
}

export async function set(context: SandboxLinkContext): Promise<void> {
  noPositionals(context)
  const { url, projectId, template, portMode, contractCommit } = linkFlags(context)
  if (!url || !projectId || !template) throw new CliError("usage", "Pass --url, --project, and --template to save the sandbox link.")
  const session = await personSession(context)
  await submit(context, session, "PUT", { url, projectId, template, portMode, contractCommit })
}

export async function test(context: SandboxLinkContext): Promise<number | void> {
  noPositionals(context)
  const flags = linkFlags(context)
  const session = await personSession(context)
  let saved: SandboxLink | null = null
  if (!flags.url || !flags.projectId || !flags.template) {
    const view = linkView(await request(context, session, "GET"))
    if (view.source === "organization") saved = view.link
  }
  const url = flags.url ?? saved?.url
  const projectId = flags.projectId ?? saved?.projectId
  const template = flags.template ?? saved?.template
  if (!url || !projectId || !template) {
    throw new CliError("connection_settings_required", saved
      ? "Use a nonempty address, project, and template to test the sandbox link."
      : "This organization does not have its own sandbox link. Pass --url, --project, and --template to test a new link without saving it.")
  }
  return submit(context, session, "POST", {
    url, projectId, template,
    portMode: flags.portMode ?? saved?.portMode,
    contractCommit: flags.contractCommit ?? saved?.contractCommit,
  })
}

export async function remove(context: Context): Promise<void> {
  noPositionals(context)
  const session = await personSession(context)
  if (dryRun(context, "DELETE", PATH)) return
  await confirmDestructive(context, "Remove this organization's sandbox link and its saved key?")
  const view = linkView(await request(context, session, "DELETE"))
  if (view.source === "organization") throw unexpectedResponse()
  const fallback = view.source === "deployment"
    ? `New sandboxes now run ${DEPLOYMENT_SERVER} where supported and turned on.`
    : `New sandboxes now run ${BUILTIN_SERVER}.`
  emit(context.io, context.json, view, `Removed the sandbox link. ${fallback}`)
}
