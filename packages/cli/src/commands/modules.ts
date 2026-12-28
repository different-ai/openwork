import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { moduleRun, moduleSet, moduleView, voiceUpstream, composerSources, reviewVoiceUpdate, moduleManifest, type ModuleChange, type ModuleManifest } from "#module-schema"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, myOrganizations, noArgs, oneArg, openSession, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field } from "../json.ts"
import { moduleReader, packageModule } from "../module-source.ts"
import { emit, table } from "../output.ts"

const PATH = "/v1/org/modules"
const SLUG = /^[a-z][a-z0-9-]{0,47}$/
const memberView = moduleView
export type ModuleFlags = { devOnce: boolean; devSync: boolean; devPreview: boolean }
type ModuleContext = Context & { flags: ModuleFlags }

function slug(value: string | undefined, name: string): string {
  if (!value || !SLUG.test(value)) throw new CliError("usage", `Expected a ${name} (a lowercase slug starting with a letter).`)
  return value
}

function readRevision(body: unknown): number {
  const revision = field(body, "revision")
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new CliError("unexpected_response", "The API did not return a valid module revision.")
  }
  return revision
}

async function moduleSession(context: Context): Promise<Session> {
  const session = await openSession(context)
  if (session.orgId) return session
  const { activeOrgId, orgs } = await myOrganizations(context, session)
  if (!activeOrgId || !orgs.some(({ id }) => id === activeOrgId)) {
    throw new CliError("unknown_organization", "No active organization. Choose one with --org.")
  }
  return { ...session, orgId: activeOrgId }
}

async function sourceSnapshot(context: Context, session: Session) {
  const body = await api(context.io, session, "GET", `${PATH}/source`)
  const parsed = moduleSet.safeParse(field(body, "modules"))
  if (!parsed.success) throw new CliError("unexpected_response", "The API did not return a valid module source snapshot.")
  return { revision: readRevision(body), modules: parsed.data }
}

async function memberSnapshot(context: Context, session: Session) {
  const body = await api(context.io, session, "GET", PATH)
  const parsed = memberView.array().safeParse(field(body, "modules"))
  if (!parsed.success) throw new CliError("unexpected_response", "The API did not return a valid module list.")
  return { revision: readRevision(body), modules: parsed.data }
}

function findModule<T extends { id: string }>(modules: T[], id: string): T {
  const found = modules.find((module) => module.id === id)
  if (!found) throw new CliError("module_not_found", `No installed module "${id}" in this organization.`)
  return found
}

async function writeChange(context: Context, session: Session, change: ModuleChange): Promise<number> {
  try {
    return readRevision(await api(context.io, session, "PUT", PATH, change))
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      throw new CliError("revision_conflict", "The installed modules changed. Review the latest revision and try again. No write was retried.")
    }
    throw error
  }
}

function review(manifest: ModuleManifest) {
  const { server, ...metadata } = manifest
  return {
    ...metadata,
    hosting: manifest.remote ? "remote" : server ? "sandbox" : "client",
    ...(server ? {
      server: Object.fromEntries(Object.entries(server).map(([action, body]) => [action, {
        bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex"),
      }])),
    } : {}),
  }
}

function printable(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
}

function pretty(value: unknown): string {
  return printable(JSON.stringify(value, null, 2))
}

export async function publish(context: Context): Promise<void> {
  const manifest = packageModule(oneArg(context, "module directory"))
  const proposed = review(manifest)
  if (context.flags.dryRun) {
    const result = { dryRun: true, organization: context.flags.org ?? context.io.env.OPENWORK_ORG_ID ?? null, manifest: proposed }
    emit(context.io, context.json, result, `Local publish preview (no upload):\n${pretty(result)}`)
    return
  }
  const session = await moduleSession(context)
  const { revision: expectedRevision, modules } = await sourceSnapshot(context, session)
  const previous = modules.find((module) => module.id === manifest.id)
  if (isDeepStrictEqual(previous, manifest)) {
    emit(context.io, context.json, { moduleId: manifest.id, revision: expectedRevision, changed: false }, `${manifest.id} is already published at revision ${expectedRevision}.`)
    return
  }
  if (!context.flags.force && context.io.interactive) {
    context.io.err(`Review publication in ${session.orgId} at revision ${expectedRevision}:\n${pretty({ previous: previous ? review(previous) : null, proposed })}`)
  }
  await confirmDestructive(context, `Publish ${manifest.id} to ${session.orgId} at revision ${expectedRevision}?`)
  const revision = await writeChange(context, session, { expectedRevision, moduleId: manifest.id, manifest })
  emit(context.io, context.json, { moduleId: manifest.id, revision, changed: true }, `Published ${manifest.id} to ${session.orgId} at revision ${revision}.`)
}

async function localUI({ io }: Context, request: unknown) {
  const url = URL.parse(io.env.OPENWORK_SERVER_URL ?? "")
  const token = io.env.OPENWORK_SERVER_TOKEN
  if (!token || !url || !["127.0.0.1", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new CliError("local_app_required", "Use a local OpenWork environment with a loopback OPENWORK_SERVER_URL and OPENWORK_SERVER_TOKEN.")
  }
  const response = await io.fetch(`${url.origin}/experimental/ui-control/request`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    redirect: "error", signal: AbortSignal.timeout(7_000),
    body: JSON.stringify(request),
  }).catch(() => null)
  const reply: unknown = await response?.json().catch(() => null)
  return response?.ok && field(reply, "ok") === true ? field(reply, "result") : null
}

export async function inspectUI(context: Context) {
  noArgs(context)
  const result = await localUI(context, { kind: "query", input: { id: "modules.ui.inspect" } })
  if (field(field(result, "tree"), "id") !== "app" || typeof field(result, "revision") !== "string") {
    throw new CliError("ui_unavailable", "Open a workspace with an approved UI release and try again.")
  }
  emit(context.io, context.json, result, pretty(result))
}

async function previewClient(context: Context, manifest: ModuleManifest) {
  const result = await localUI(context, { kind: "command", input: { id: "modules.preview", args: { manifest } } })
  if (field(result, "status") !== "awaiting_review" || field(result, "id") !== manifest.id) {
    throw new CliError("preview_unconfirmed", "Preview not confirmed. Check the local window for a pending review and make sure module previews are enabled.")
  }
}

export async function dev(context: ModuleContext): Promise<void> {
  const directory = oneArg(context, "module directory")
  const { devOnce, devSync, devPreview, dryRun, org } = context.flags
  if (devPreview && devSync) throw new CliError("usage", "Choose --preview for this window or --sync for a test organization.")
  if (devSync && !org?.trim()) throw new CliError("usage", "To sync, choose a test organization explicitly with --sync --org <id-or-slug>.")
  let sync: { session: Session; id: string; revision: number; installed?: ModuleManifest } | undefined
  let previous: ModuleManifest | undefined
  let previousError: string | undefined
  const output = (data: unknown, human: string) => {
    if (context.json && !devOnce) context.io.out(JSON.stringify(data))
    else emit(context.io, context.json, data, human)
  }
  const check = async () => {
    let manifest: ModuleManifest
    try {
      manifest = packageModule(directory)
    } catch (error) {
      if (devOnce || !(error instanceof CliError)) throw error
      if (error.message !== previousError) {
        context.io.err(context.json ? JSON.stringify({ error: error.code, message: error.message }) : `Error: ${error.message}`)
        previousError = error.message
      }
      return
    }
    const recovered = previousError !== undefined
    previousError = undefined
    if (!recovered && isDeepStrictEqual(previous, manifest)) return
    if (devPreview && (manifest.server || manifest.remote)) {
      throw new CliError("client_module_required", "Local previews accept client-only modules. Use --sync with a test organization for hosted actions.")
    }
    if (devPreview && !dryRun) {
      await previewClient(context, manifest)
      output({ moduleId: manifest.id, status: "awaiting_review" }, `Review ${manifest.id} in your local OpenWork window.`)
    } else if (devSync && !dryRun) {
      if (!sync) {
        const session = await moduleSession(context)
        const snapshot = await sourceSnapshot(context, session)
        sync = { session, id: manifest.id, revision: snapshot.revision, installed: snapshot.modules.find((module) => module.id === manifest.id) }
      }
      if (sync.id !== manifest.id) {
        throw new CliError("module_id_changed", "The module ID changed. Restart dev --sync to target the new module.")
      }
      const changed = !isDeepStrictEqual(sync.installed, manifest)
      if (changed) {
        sync.revision = await writeChange(context, sync.session, { expectedRevision: sync.revision, moduleId: sync.id, manifest })
        sync.installed = manifest
      }
      output({ moduleId: sync.id, organizationId: sync.session.orgId, revision: sync.revision, changed },
        `${changed ? "Synced" : "Already synced"} ${sync.id} in ${sync.session.orgId} at revision ${sync.revision}.`)
    } else {
      const data = {
        valid: true, manifest: manifest.server || manifest.remote ? review(manifest) : manifest,
        ...(dryRun ? { dryRun: true } : {}), ...(devSync ? { organization: org } : {}),
      }
      output(data, `${devSync ? `Dry run for ${org}: validated` : "Validated"} ${manifest.id} (${manifest.version}).`)
    }
    previous = manifest
  }
  await check()
  if (devOnce) return
  if (!context.json) context.io.err("Watching openwork.json and its referenced files. Press Ctrl+C to stop.")
  for (;;) {
    await context.io.sleep(500)
    await check()
  }
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const snapshot = await memberSnapshot(context, session)
  emit(context.io, context.json, snapshot, snapshot.modules.length
    ? `Module revision ${snapshot.revision}\n${table(["ID", "NAME", "VERSION", "HOSTING"], snapshot.modules.map((module) => [module.id, printable(module.name), printable(module.version), module.hosting]))}`
    : `No modules installed (revision ${snapshot.revision}).`)
}

export async function show(context: Context): Promise<void> {
  const id = slug(oneArg(context, "module ID"), "module ID")
  const session = await openSession(context)
  const { revision, modules } = await memberSnapshot(context, session)
  const result = { revision, module: findModule(modules, id) }
  emit(context.io, context.json, result, pretty(result))
}

export async function remove(context: Context): Promise<void> {
  const moduleId = slug(oneArg(context, "module ID"), "module ID")
  const session = await moduleSession(context)
  const { revision: expectedRevision, modules } = await memberSnapshot(context, session)
  findModule(modules, moduleId)
  const change: ModuleChange = { expectedRevision, moduleId, manifest: null }
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, organizationId: session.orgId, change }, `Would remove ${moduleId} from ${session.orgId} at revision ${expectedRevision}.`)
    return
  }
  await confirmDestructive(context, `Remove ${moduleId} from ${session.orgId} at revision ${expectedRevision}?`)
  const revision = await writeChange(context, session, change)
  emit(context.io, context.json, { moduleId, revision }, `Removed ${moduleId} from ${session.orgId} at revision ${revision}.`)
}

export async function fork(context: Context): Promise<void> {
  const [target, directory, ...extra] = context.args
  if (target !== "composer.button.voice" || !directory || extra.length) {
    throw new CliError("usage", "Usage: openwork modules fork composer.button.voice <new-dir> [--dry-run]")
  }
  const unit = voiceUpstream.parse({ target, ...composerSources()[target] })
  const manifest = moduleManifest.parse({
    id: "my-microphone", name: "My microphone", version: "1.0.0", reason: "Customize the dictation button in this composer.",
    permissions: ["composer.style"], actions: [], modifications: { [target]: unit.source },
  })
  if (!context.flags.dryRun) {
    try {
      mkdirSync(directory, { mode: 0o700 })
      for (const [name, value] of [["upstream.json", unit], ["openwork.json", manifest]] as const) {
        writeFileSync(join(directory, name), pretty(value) + "\n", { flag: "wx", mode: 0o600 })
      }
    } catch {
      throw new CliError("local_export", "Choose a new directory under a writable parent. Existing files are never overwritten.")
    }
  }
  const result = { directory, upstream: unit, manifest, dryRun: context.flags.dryRun }
  emit(context.io, context.json, result, context.flags.dryRun ? pretty(result) :
    "Edit openwork.json in " + directory + ". Keep upstream.json for comparison after updating OpenWork.")
}

export async function diff(context: Context): Promise<void> {
  const directory = oneArg(context, "module directory")
  const manifest = packageModule(directory)
  const edited = manifest.modifications?.["composer.button.voice"]
  if (!edited) throw new CliError("invalid_module_source", "This module has no editable microphone.")
  const raw = moduleReader(directory)("upstream.json")
  try {
    const base = voiceUpstream.parse(JSON.parse(raw))
    const upstream = composerSources()[base.target]
    const update = reviewVoiceUpdate(base, edited, upstream)
    const report = { target: base.target, base, local: edited, upstream, changes: update.changes, proposed: update.source }
    emit(context.io, context.json, report, pretty(report))
  } catch {
    throw new CliError("invalid_module_source", "Check the saved upstream revision and its dependencies before comparing.")
  }
}

export async function source(context: Context): Promise<void> {
  const id = slug(oneArg(context, "module ID"), "module ID")
  const { modules } = await sourceSnapshot(context, await moduleSession(context))
  const manifest = findModule(modules, id)
  emit(context.io, context.json, manifest, pretty(manifest))
}

export async function run(context: Context): Promise<void> {
  const [id, actionId, text, ...extra] = context.args
  if (extra.length) throw new CliError("usage", "Usage: openwork modules run <id> <action> [text]")
  const moduleId = slug(id, "module ID")
  const action = slug(actionId, "action ID")
  const session = await moduleSession(context)
  const { revision, modules } = await memberSnapshot(context, session)
  const module = findModule(modules, moduleId)
  const selected = module.actions.find((entry) => entry.id === action && entry.kind === "run")
  if (!selected) throw new CliError("action_not_found", `Module ${moduleId} does not declare a run action named ${action}.`)
  const input = selected.input ?? "none"
  if (input === "none" ? text !== undefined : text === undefined) {
    throw new CliError("usage", input === "none" ? `${moduleId}/${action} takes no text.` : `${moduleId}/${action} requires an explicit text argument.`)
  }
  const parsed = moduleRun.safeParse({ revision, moduleId, action, ...(text === undefined ? {} : { text }) })
  if (!parsed.success) throw new CliError("usage", "Invalid module run input. Check the text length and try again.")
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, organizationId: session.orgId, run: parsed.data }, `Would run ${moduleId}/${action} in ${session.orgId} at revision ${revision}.`)
    return
  }
  const response = await api(context.io, session, "POST", `${PATH}/run`, parsed.data).catch(error => {
    if (error instanceof ApiError && error.status === 428) {
      throw new CliError("needs_approval", "Review the tool request in OpenWork chat before running this action again.")
    }
    throw error
  })
  const result = field(response, "text")
  if (typeof result !== "string") throw new CliError("unexpected_response", "The API did not return a module result.")
  emit(context.io, context.json, { text: result }, printable(result))
}
