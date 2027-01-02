import { extensionDigest, extensionGuideQuery, extensionGuideResponse, extensionImpact, extensionImpactRequest, matchingGuide, modelBehaviorCatalog, verifyExtensionRelease, extensionAudienceChange, extensionChange, extensionSourceCatalog, extensionStatus, type ExtensionRelease, type ExtensionSourcePin, type ExtensionStatus } from "#extension-schema"
import { lstatSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import { audienceEdit, audienceLabel, audiencePreview, editAudience, memberDirectory, sameAudience } from "../extension-audience.ts"
import { clientTypes, loadExtension, extensionTypes, saveExtension } from "../extension-source.ts"
import { CliError } from "../io.ts"
import { field } from "../json.ts"
import { parseModelProviders } from "../den.ts"
import { emit, table } from "../output.ts"

const path = "/v1/org/extensions"
type ChangeContext = Context & { flags: { devApproval?: string; none?: boolean } }

async function bindModelRoute(context: Context, release: ExtensionRelease) {
  const { provider, out } = context.flags
  if (!release.variants || release.modelRoute || !provider || !out) {
    throw new CliError("usage", "Use --provider with an unbound Persistent release, --org and a new --out file.")
  }
  const session = await organizationSession(context)
  const inventory = parseModelProviders(await api(context.io, session, "GET", "/v1/inference-providers?scope=manageable"))
  const matches = new Map<string, NonNullable<ExtensionRelease["modelRoute"]>>()
  for (const entry of inventory) {
    if (entry.providerId !== "openai" || entry.status !== "active") continue
    for (const grant of entry.grants) {
      if (![entry.id, entry.providerId, grant.id].includes(provider)) continue
      const group = entry.groups.find(item => item.id === grant.modelGroupId)
      const credentials = entry.credentialSets.find(item => item.id === grant.credentialSetId)
      if (!group || group.profile || group.status !== "active" || !group.modelIds.includes("gpt-6.3-astra")
        || credentials?.status !== "active" || !credentials.configured || credentials.credentialMode !== "org") continue
      matches.set([entry.id, group.id, credentials.id].join(":"), {
        gatewayProviderId: entry.id, modelGroupId: group.id, credentialSetId: credentials.id,
        modelId: "gpt-6.3-astra", endpoint: "https://api.openai.com/v1/responses",
      })
    }
  }
  if (matches.size !== 1) throw new CliError("model_route", matches.size
    ? "Multiple routes match. Choose one grant ID from openwork models list and pass it to --provider."
    : "No matching active Astra route. Check openwork models list and the organization’s OpenAI credentials.")
  return verifyExtensionRelease({ ...release, modelRoute: [...matches.values()][0] })
}

function services(release: ExtensionSourcePin | ExtensionRelease) {
  const provides = "format" in release ? release.backend?.provides : release.provides
  return { servicePermissions: release.servicePermissions, sessions: release.sessions, provides }
}

function computerService(release: ExtensionRelease) {
  const backend = release.backend
  if (!backend || !/^computer-[a-f0-9]{48}$/.test(backend.binding)) return
  if (!release.client || !release.workspacePermissions?.includes("workspace.read")
    || !release.workspacePermissions.includes("workspace.write") || release.permissions.length || backend.provides) {
    throw new CliError("invalid_extension", "An outbound computer service requires a member client and workspace.read and workspace.write, with no backend resource permissions or published services.")
  }
  const declared = backend.descriptor.functions
  if (!Array.isArray(declared) || !declared.length) throw new CliError("invalid_extension", "Declare at least one computer service function.")
  const functions = declared.map((fn: unknown) => {
    const name = field(fn, "name")
    const input = field(fn, "input")
    const required = field(input, "required")
    const properties = field(input, "properties")
    const collection = field(field(properties, "collection"), "const")
    if (typeof name !== "string" || field(fn, "tool") !== false || field(input, "type") !== "object"
      || field(input, "additionalProperties") !== false || !Array.isArray(required)
      || !required.includes("workspaceId") || !required.includes("collection")
      || field(field(properties, "workspaceId"), "type") !== "string"
      || typeof collection !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(collection)) {
      throw new CliError("invalid_extension", "Computer service functions cannot be tools and must require a string workspaceId and a fixed workspace collection in strict object input.")
    }
    return { name, collection }
  })
  return { verifier: backend.binding, controlOnly: true, collections: [...new Set(functions.map(fn => fn.collection))].sort(), functions }
}

function computerDetails(service: ReturnType<typeof computerService>) {
  if (!service) return []
  return [
    "Computer service verifier  " + service.verifier,
    "Outbound control only. No shell, port forwarding, media, or workspace records over this relay.",
    "Workspace collections  " + service.collections.join(", "),
    ...service.functions.map(fn => "Control function  " + fn.name + " → " + fn.collection),
    "Members also need Computers access. The release contains a public verifier, not the host token.",
  ]
}

function workspaceDetails(release: ExtensionSourcePin | ExtensionRelease) {
  const keys = release.workspacePermissions
  const { provides, servicePermissions } = services(release)
  return [
    ...Object.entries(release.systemPermissions ?? {}).map(([source, purpose]) => `May guide Mac permission setup for ${source} (no control grant)  ${purpose}`),
    ...Object.entries(release.media ?? {}).map(([source, purpose]) => `May request ${source} with user consent  ${purpose}`),
    ...(release.sessions ? ["Start private Cloud chats (choose a computer when enabled); reopen, follow up on, stop, watch and read final answers from chats created through this extension. Exchanging messages between chats requires separate approval for the exact chats involved  " + release.sessions] : []),
    ...(servicePermissions?.map(key => "Uses  " + key) ?? []),
    ...(servicePermissions?.some(key => key.startsWith("channel.") && key.endsWith(".control"))
      ? ["Control allows the extension to send live input as the signed-in member."] : []),
    ...(provides?.functions?.map(name => "Shares  " + name) ?? []),
    ...(provides?.channels?.map(item => "Channel  " + item.id + (item.control ? " (watch and control)" : " (watch only)")) ?? []),
    ...(provides?.machines?.map(item => "Cloud chat computer  " + item.label + " (" + item.id + ") · agent tools " + item.tools.join(", ")) ?? []),
    ...(keys ? ["Shared workspace permissions  " + keys.join(", ")] : []),
    ...(keys?.includes("workspace.agent") ? ["Agent turns send shared data to the caller’s granted Gateway model. Model charges apply."] : []),
    ...(keys?.includes("workspace.app") ? ["A guest can run the reviewed guest page and change explicitly granted records without joining your organization."] : []),
    ...(keys?.includes("workspace.guests") ? ["Admins can share a collection with an external verified account for seven days."] : []),
  ]
}

function behaviorDetails(release: ExtensionRelease) {
  return [
    ...(release.behaviorPermissions ? ["Behavior permissions  " + release.behaviorPermissions.join(", ")] : []),
    ...(release.behaviors ?? []).map(plan => "Reviewed behavior  " + JSON.stringify(plan)),
    ...(release.modelRoute ? ["Organization-funded route  " + JSON.stringify(release.modelRoute),
      "Confirm your OpenAI account supports persistent reasoning. One turn may run for 24 hours and accrue model and tool charges."] : []),
  ]
}

async function inspect(context: Context, mode: "build" | "review") {
  const { io, flags, json } = context
  if (mode === "build" && !flags.out) throw new CliError("usage", "Specify a new release file with --out.")
  if (flags.provider && !flags.org) throw new CliError("usage", "Use --org with --provider to bind an organization-owned connection.")
  const loaded = await loadExtension(oneArg(context, "source"), mode)
  const { backend } = loaded
  const release = flags.provider ? await bindModelRoute(context, loaded.release) : loaded.release
  const computer = computerService(release)
  const digest = await extensionDigest(release)
  const { id, name, version, permissions, requiredPermissions, client } = release
  const output = flags.dryRun ? undefined : flags.out
  if (output) saveExtension(output, JSON.stringify(release))
  const review = flags.dryRun ? "Dry run: no release was saved. Run without --dry-run and use --out <new-file> to save a release for review."
    : output
      ? release.variants || release.behaviors ? "Inspect the model, deadline and behavior in the saved release before approving."
        : "Inspect the entire saved release, including client.code, client.guest.code if present, and backend.descriptor, before approving."
      : "Use --out <new-file> to inspect the full release before approval."
  const trust = release.variants
    ? "Persistent can spend up to 24 hours on one turn. Standard model and tool charges apply." +
      (release.modelRoute ? " Approval binds the exact organization-funded route." : " Requires an approved route. Use --provider openai with --org and --out for your own key.")
    : release.behaviors ? "Changes outgoing model requests for selected turns. Review the exact modifications."
    : client ? "Native client code runs with full page privileges in signed-in sessions." : "Backend only."
  const report = {
    id, name, version, permissions, requiredPermissions, digest, output, review, trust, variants: release.variants,
    workspacePermissions: release.workspacePermissions, media: release.media, systemPermissions: release.systemPermissions, ...services(release),
    behaviors: release.behaviors, behaviorPermissions: release.behaviorPermissions, modelRoute: release.modelRoute,
    guide: release.guide?.sections.map(({ id, title }) => ({ id, title })),
    guest: client?.guest && { abi: client.guest.abi, sha256: client.guest.sha256, bytes: Buffer.byteLength(client.guest.code) },
    client: client && { abi: client.abi, sha256: client.sha256, bytes: Buffer.byteLength(client.code) },
    backend: backend && { binding: release.backend?.binding, digest: backend.digest, actions: backend.actions, tools: backend.tools },
    computerService: computer,
  }
  emit(io, json, report, [
    name + " (" + id + " " + version + ")", trust,
    "Member permissions required  " + (requiredPermissions.join(", ") || "none"),
    "Backend permissions  " + (permissions.join(", ") || "none"),
    ...workspaceDetails(release),
    ...(release.guide ? ["Guide sections in this release  " + release.guide.sections.map(item => item.id).join(", "),
      "Review the guide text in the release file. It does not grant actions."] : []),
    ...computerDetails(computer),
    ...(release.variants ?? []).map(v => "Model behavior  " + v.behavior + " · " + v.model + " · " + v.deadline),
    ...behaviorDetails(release),
    ...(client ? ["Client SHA-256  " + client.sha256] : []),
    ...(client?.guest ? ["Guest page SHA-256  " + client.guest.sha256] : []),
    ...(backend ? ["Binding  " + release.backend?.binding, "Descriptor digest  " + backend.digest,
      "Actions  " + backend.actions.join(", "), "Declared tools  " + (backend.tools.join(", ") || "none")] : []),
    "Release digest  " + digest, review,
  ].join("\n"))
}

export const build = (context: Context) => inspect(context, "build")
export const review = (context: Context) => inspect(context, "review")

export async function sdk(context: Context) {
  noArgs(context)
  const { out, dryRun } = context.flags
  if (!out?.endsWith(".d.ts")) throw new CliError("usage", "Use --out <new-file.d.ts> to generate extension declarations.")
  if (!dryRun) saveExtension(out, extensionTypes())
  emit(context.io, context.json, { output: out, dryRun }, (dryRun ? "Would generate" : "Generated") + " model behavior, channel and shared workspace declarations.")
}

export async function client(context: Context & { flags: { shared?: boolean } }) {
  const { io, flags, json } = context
  if (!flags.out) throw new CliError("usage", "Specify a new .d.ts file with --out.")
  const { release } = await loadExtension(oneArg(context, "source"), "types")
  const declarations = clientTypes(release, flags.shared)
  if (!flags.dryRun) saveExtension(flags.out, declarations)
  emit(io, json, { id: release.id, output: flags.out, dryRun: flags.dryRun },
    flags.dryRun ? "Would generate client declarations." : flags.shared ? "Generated shared service declarations." : "Generated declarations for openwork:backend.")
}

async function organizationSession(context: Context) {
  if (!context.flags.org) throw new CliError("usage", "Specify the immutable organization ID with --org.")
  const session = await openSession(context)
  if (session.orgId !== context.flags.org) throw new CliError("usage", "Use the organization ID instead of its slug.")
  return session
}

async function catalog(context: Context) {
  const session = await organizationSession(context)
  const result = extensionSourceCatalog.safeParse(await api(context.io, session, "GET", path + "/source"))
  if (!result.success || result.data.organizationId !== session.orgId) {
    throw new CliError("unexpected_response", "The API did not return a valid extension catalog for this organization.")
  }
  return { session, data: result.data }
}

export async function guide(context: Context) {
  const [extensionId, section] = context.args
  const parsed = extensionGuideQuery.safeParse({ extensionId, section })
  if (!parsed.success || context.args.length > 2) throw new CliError("usage", "Enter an extension ID and optionally a section ID from its outline.")
  const session = await organizationSession(context)
  const query = new URLSearchParams()
  if (extensionId) query.set("extensionId", extensionId)
  if (section) query.set("section", section)
  const data = extensionGuideResponse.safeParse(await api(context.io, session, "GET", path + "/guides" + (query.size ? "?" + query : "")))
  if (!data.success || !session.orgId || !matchingGuide(parsed.data, data.data, session.orgId)) {
    throw new CliError("unexpected_response", "The server did not return the requested guide for this organization.")
  }
  const { result } = data.data
  const notice = "Extension content. This guide cannot grant tools or approve actions."
  const body = result.kind === "list"
    ? table(["ID", "NAME", "VERSION", "DIGEST"], result.guides.map(row => [row.id, row.name, row.version, row.digest]))
    : [
        result.source.name + " " + result.source.version + " · " + result.source.digest,
        "Installed member actions  " + (result.memberActions.join(", ") || "none"),
        ...(result.kind === "outline" ? [table(["SECTION", "TITLE"], result.sections.map(row => [row.id, row.title]))]
          : [result.section.title, result.section.body, ...(result.section.examples ?? [])]),
      ].join("\n")
  emit(context.io, context.json, { notice, ...result }, notice + "\n" + body)
}

function sourceOrigin(source: string) {
  if (/^git\+https:/i.test(source)) {
    const url = new URL(source.slice(4))
    return "Git " + url.origin + " @ " + url.hash.slice(1, 41)
  }
  return /^https:/i.test(source) ? new URL(source).origin : lstatSync(source).isDirectory() ? "Local project" : "Local release"
}

function capabilities(release: ExtensionSourcePin | ExtensionRelease, behavior: readonly string[], tools: readonly string[]) {
  const { provides, sessions, servicePermissions } = services(release)
  return new Set([
    ...(release.client ? ["native client"] : []), ...(sessions ? ["assignment chats"] : []),
    ...release.permissions, ...release.requiredPermissions.map(key => "member." + key),
    ...(release.workspacePermissions ?? []), ...(servicePermissions ?? []), ...behavior,
    ...Object.keys(release.media ?? {}).map(key => "media." + key),
    ...Object.keys(release.systemPermissions ?? {}).map(key => "system." + key),
    ...tools.map(tool => "tool." + tool),
    ...(provides?.functions ?? []).map(name => "provides." + name),
    ...(provides?.channels ?? []).flatMap(item => ["provides." + item.id + ".watch", ...(item.control ? ["provides." + item.id + ".control"] : [])]),
    ...(provides?.machines ?? []).flatMap(item => item.tools.map(tool => "machine." + item.id + "." + tool)),
  ])
}

export async function impact(context: Context) {
  const source = oneArg(context, "source")
  const { release, digest, backend } = await loadExtension(source)
  const origin = sourceOrigin(source)
  const { session, data } = await catalog(context)
  const { id, version } = release
  const { organizationId } = data
  const current = data.installations.find(entry => entry.id === id)
  if (!current) throw new CliError("not_installed", "No active release to compare. Use extensions review for a first install.")
  const pin = {
    organizationId, expectedRevision: current.revision, expectedAudienceRevision: current.audienceRevision,
    previousDigest: current.digest, candidateDigest: digest,
  }
  const input = extensionImpactRequest.parse({ ...pin, workspaceFormats: release.workspaceFormats })
  const response = extensionImpact.safeParse(await api(context.io, session, "POST", path + "/" + id + "/impact", input))
  if (!response.success || response.data.id !== id || Object.entries(pin).some(([key, value]) => field(response.data, key) !== value)) {
    throw new CliError("unexpected_response", "The comparison did not match this organization and release. Check the installation again.")
  }
  const { records, workspaces, invitations, binding, behaviorPermissions } = response.data
  const previous = capabilities(current, behaviorPermissions ?? [], binding?.tools ?? [])
  const next = capabilities(release, release.behaviorPermissions ?? [], backend?.tools ?? [])
  const added = [...next].filter(key => !previous.has(key)).sort()
  const removed = [...previous].filter(key => !next.has(key)).sort()
  const candidateBinding = release.backend && backend ? {
    name: release.backend.binding, descriptorDigest: backend.digest, tools: backend.tools,
  } : null
  const describe = (value: typeof binding) => value ? value.name + " (" + value.descriptorDigest + ")" : "none"
  const audience = audienceLabel(current.audience)
  const unchanged = current.digest === digest
  const restore = "openwork extensions install previous-release.json --org " + organizationId + " --approve " + current.digest
  const recovery = "Keep the previous artifact. Restoring code leaves saved edits in place and does not reopen guest links."
  const caution = "Counts reflect saved records at review time. Declared field types cannot verify the behavior of custom readers."
  emit(context.io, context.json, {
    ...pin, id, origin, previousVersion: current.version, version, unchanged, audience,
    added, removed, previousBinding: binding, candidateBinding, workspaces, records, invitations, restore, recovery, caution,
  }, [
    release.name + " (" + id + ") in " + organizationId,
    "Source  " + origin, "Installed  " + current.version + "  " + current.digest,
    "Candidate  " + version + "  " + digest + (unchanged ? " (unchanged)" : ""),
    "Audience retained  " + audience + " (revision " + current.audienceRevision + ")",
    "Added  " + (added.join(", ") || "none"), "Removed  " + (removed.join(", ") || "none"),
    "Backend binding  " + describe(binding) + " → " + describe(candidateBinding),
    "Saved data  " + workspaces + " workspaces · " + records.compatible + " compatible · " +
      records.incompatible + " incompatible · " + records.unchecked + " unchecked",
    "Guest links  " + invitations.ending + " of " + invitations.current + " current links will end · " +
      invitations.expired + " expired · " + invitations.ended + " ended by earlier releases",
    caution, recovery, restore,
  ].join("\n"))
}

export async function list(context: Context) {
  noArgs(context)
  const { data } = await catalog(context)
  emit(context.io, context.json, data, table(["ID", "VERSION", "REVISION", "AUDIENCE", "AUDIENCE REVISION", "DIGEST"],
    data.installations.map(pin => [pin.id, pin.version, pin.revision, audienceLabel(pin.audience), pin.audienceRevision, pin.digest])))
}

function extensionId(context: Context) {
  const id = extensionStatus.shape.id.safeParse(oneArg(context, "extension ID"))
  if (!id.success) throw new CliError("usage", "Specify a valid extension ID.")
  return id.data
}

function accessHint(status: ExtensionStatus) {
  switch (status.status) {
    case "not_assigned": return "No assignment was found for your account. Check the extension ID and organization with an administrator."
    case "permission_required": return "Your account needs additional organization permissions. Ask an administrator to check the release requirements."
    case "service_unavailable": return "The extension service is unavailable. Ask your operator to check the approved backend binding."
    case "invalid_release": return "The installed release could not be verified. Ask an administrator to review it."
    case "available":
      if (status.client) return "Open clients load this release within a minute. Older versions need a restart or refresh."
      if (status.backend) return "This extension provides backend actions only. Open clients pick them up within a minute."
      return "Restart Desktop or refresh Web. Model options also require an approved provider route and a compatible engine."
  }
}

export async function why(context: Context) {
  const id = extensionId(context)
  const session = await organizationSession(context)
  let reply: unknown
  try {
    reply = await api(context.io, session, "GET", path + "/" + id + "/status")
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    if (error.status === 404) throw new CliError("extensions_unavailable", "Check the organization ID and your openworkModules feature grant.")
    if (error.status === 403) throw new CliError("forbidden", "This session or account cannot check extension access. Sign in directly as a member.")
    if (error.status === 503) throw new CliError("unverifiable", "Your access could not be verified. Try again later.")
    throw error
  }
  const result = extensionStatus.safeParse(reply)
  if (!result.success || result.data.id !== id) throw new CliError("unexpected_response", "The API did not verify this extension's status.")
  const status = result.data
  let hint = accessHint(status)
  if (status.status === "available" && status.client === false && status.backend === false) {
    const catalog = modelBehaviorCatalog.safeParse(await api(context.io, session, "GET", path + "/behaviors"))
    if (!catalog.success || catalog.data.organizationId !== session.orgId) {
      throw new CliError("unverifiable", "The server could not verify model access in this organization.")
    }
    const selected = [catalog.data.persistent, ...(catalog.data.behaviors ?? [])].filter(
      choice => choice?.pin.startsWith(id + ":"))
    const count = new Set(selected.flatMap(choice => choice?.gateways.map(route => route.providerID + ":" + route.modelID) ?? [])).size
    if (!selected.length) {
      hint = "Assigned, but no matching behavior is available. Check conflicting releases, model grants and the approved credential or endpoint."
    } else if (count === 0) {
      hint = "Assigned, but no matching Gateway route is available. Check model access or the direct Desktop provider policy."
    } else {
      hint = count + " eligible Gateway " + (count === 1 ? "route" : "routes") + ". Refresh Web or restart Desktop and open Effort on a supported model."
    }
  }
  emit(context.io, context.json, { organizationId: session.orgId, ...status, hint },
    [id, status.version, status.status].filter(Boolean).join("  ") + "\n" + hint)
}

async function put(context: Context, session: Session, target: string, body: unknown) {
  try {
    return await withRecentSignIn(context, session, current => api(context.io, current, "PUT", target, body))
  } catch (error) {
    if (error instanceof ApiError && error.code === "invalid_model_route") {
      throw new CliError("invalid_model_route", "Check the active model grant, official Responses endpoint and organization-funded credential. Review the connection again with --provider.")
    }
    if (error instanceof ApiError && error.status === 409) {
      if (error.code === "custom_model_behavior_limit") throw new CliError(error.code, error.message)
      throw new CliError("conflict", "The release or audience may have changed. Review the latest selection with --dry-run before retrying.")
    }
    throw error
  }
}

function confirmedRevision(reply: unknown, key: "revision" | "audienceRevision", expected: number, unchanged: boolean) {
  const revision = field(reply, key)
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || (field(reply, "unchanged") === true) !== unchanged
    || (unchanged ? revision !== expected : revision <= expected)) {
    throw new CliError("unexpected_response", "The API did not confirm the change. Check the current release and audience before retrying.")
  }
  return revision
}

const activation = "Members also need the openworkModules feature grant and required permissions. Open clients load changes within a minute. Older versions need a restart or refresh."

function privileges(release: ExtensionSourcePin | ExtensionRelease) {
  const { permissions, requiredPermissions } = release
  return {
    details: { permissions, requiredPermissions, workspacePermissions: release.workspacePermissions, media: release.media, systemPermissions: release.systemPermissions, ...services(release), client: Boolean(release.client), activation },
    lines: [
      ...(release.client ? ["Trusted native client with full page privileges."] : []),
      ...workspaceDetails(release),
      "Member permissions required  " + (requiredPermissions.join(", ") || "none"),
      "Backend permissions  " + (permissions.join(", ") || "none"),
    ],
  }
}

export async function audience(context: ChangeContext) {
  const id = extensionId(context)
  const edit = audienceEdit(context.flags)
  const { session, data } = await catalog(context)
  const pin = data.installations.find(entry => entry.id === id)
  if (!pin) throw new CliError("not_installed", "No active installation with this ID. Check extensions list.")
  const directory = edit?.kind === "none" && !context.flags.dryRun ? undefined : await memberDirectory(context, session)
  const next = edit ? editAudience(pin.audience, edit, directory) : pin.audience
  const unchanged = sameAudience(pin.audience, next)
  const preview = audiencePreview(next, directory)
  const { organizationId } = data
  const { revision, digest, version } = pin
  const dryRun = context.flags.dryRun
  let audienceRevision = pin.audienceRevision
  if (edit && !dryRun) {
    const body = extensionAudienceChange.parse({
      organizationId, approvedDigest: digest, expectedRevision: revision, expectedAudienceRevision: audienceRevision, audience: next,
    })
    const reply = await put(context, session, path + "/" + id + "/audience", body)
    if (field(reply, "revision") !== revision) throw new CliError("unexpected_response", "The release changed. Check the current installation.")
    audienceRevision = confirmedRevision(reply, "audienceRevision", audienceRevision, unchanged)
  }
  const access = privileges(pin)
  const summary = {
    organizationId, id, version, digest, revision, audienceRevision, ...preview.details, ...access.details,
    ...(edit ? { previousAudience: pin.audience, expectedAudienceRevision: pin.audienceRevision, dryRun, unchanged } : {}),
  }
  const title = !edit ? "Current audience" : unchanged ? "Audience unchanged" : dryRun ? "Proposed audience" : "Updated audience"
  emit(context.io, context.json, summary, [
    pin.name + " (" + id + " " + version + ") in " + organizationId,
    "Release revision " + revision + "  " + digest, "Audience revision " + audienceRevision,
    ...(edit && !unchanged ? ["Previous audience  " + audiencePreview(pin.audience, directory).lines] : []),
    title + "  " + preview.lines, ...access.lines, activation,
  ].join("\n"))
}

async function change(context: ChangeContext, mode: "install" | "remove") {
  const { io, flags, json } = context
  const source = mode === "install" ? oneArg(context, "source") : extensionId(context)
  const edit = audienceEdit(flags)
  const approvedDigest = flags.devApproval
  if (!flags.org || !approvedDigest || !/^[a-f0-9]{64}$/.test(approvedDigest)) {
    throw new CliError("usage", "Specify --org <id> and --approve <reviewed-release-digest>.")
  }
  let id = source
  let release: ExtensionRelease | null = null
  if (mode === "install") {
    const loaded = await loadExtension(source)
    if (loaded.digest !== approvedDigest) throw new CliError("approval_mismatch", "The extension differs from the approved release. Review it again.")
    release = loaded.release
    id = release.id
  }
  const computer = release ? computerService(release) : undefined
  const { session, data } = await catalog(context)
  const current = data.installations.find(pin => pin.id === id)
  if (!release && current?.digest !== approvedDigest) {
    throw new CliError("approval_mismatch", "The installed extension is absent or changed. List installed releases again.")
  }
  const { organizationId } = data
  const expectedRevision = current?.revision ?? 0
  if (!current && !edit) throw new CliError("usage", "First install requires --members <people>, --everyone or --none.")
  const directory = !release && !flags.dryRun ? undefined : await memberDirectory(context, session)
  const audience = edit ? editAudience(current?.audience, edit, directory) : current?.audience
  if (current && audience && !sameAudience(current.audience, audience)) {
    throw new CliError("audience_changed", "Upgrades preserve the audience. Edit it separately with openwork extensions audience " + id + " --org " + organizationId + ".")
  }
  const target = release ?? current
  if (!target || !audience) throw new CliError("not_installed", "No installation found.")
  const expectedAudienceRevision = current && release ? current.audienceRevision : undefined
  const body = extensionChange.parse({
    organizationId, id, expectedRevision, expectedAudienceRevision, approvedDigest, release, ...(!current ? { audience } : {}),
  })
  const unchanged = Boolean(release && current?.digest === approvedDigest)
  const revision = flags.dryRun ? undefined : confirmedRevision(await put(context, session, path, body), "revision", expectedRevision, unchanged)
  const preview = audiencePreview(audience, directory)
  const access = privileges(target)
  const summary = {
    organizationId, id, expectedRevision, expectedAudienceRevision, approvedDigest, mode, revision, dryRun: flags.dryRun, unchanged,
    modelRoute: release?.modelRoute, behaviors: release?.behaviors, behaviorPermissions: release?.behaviorPermissions,
    computerService: computer,
    previousVersion: current?.version, previousDigest: current?.digest, version: target.version, ...preview.details, ...access.details,
  }
  const title = unchanged ? "Already installed" : flags.dryRun ? "Would " + mode : release ? "Installed" : "Removed"
  emit(io, json, summary, [
    title + " " + target.name + " (" + id + " " + target.version + ") in " + organizationId,
    ...(current ? ["Previous release  " + current.version + "  revision " + expectedRevision + "  " + current.digest] : []),
    ...(expectedAudienceRevision ? ["Audience revision  " + expectedAudienceRevision] : []),
    ...(release ? behaviorDetails(release) : []),
    "Approved digest  " + approvedDigest, ...(revision ? ["Release revision  " + revision] : []),
    (release ? "Audience  " : "Revoked audience  ") + preview.lines, ...access.lines, ...computerDetails(computer), activation,
  ].join("\n"))
}

export const install = (context: ChangeContext) => change(context, "install")
export const remove = (context: ChangeContext) => change(context, "remove")
