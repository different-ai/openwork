import { existsSync, readFileSync } from "node:fs"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, noArgs, oneArg, openSession, type Context } from "../context.ts"
import { parseOrgDetails, type OrgDetails } from "../den.ts"
import { audienceFromFlags, describeAccess } from "../directory.ts"
import { CliError } from "../io.ts"
import { field, items, optionalText, requiredText, text } from "../json.ts"
import { emit, table } from "../output.ts"

const ARTIFACTS = "/v1/mcp-apps"
const WORKFLOWS = "/v1/workflows"
const REVISION = /\/revisions\/([^/]+)\//
const WHOLE_PLUGIN = "Access is given on the artifact's Plugin, so it covers everything else in that Plugin too."
const NO_STORAGE = "Artifacts have no SQLite or other database of their own, so --storage is not supported. The storage that exists is typed collections, which an artifact declares when it is built in chat, and only where the artifactStorage feature is on. An artifact you replace keeps the collections it already has."
const LIMITS = "An artifact is a React view that runs in a sandboxed frame: it cannot listen on a port, run timers on a server, or fetch from the network."

type Artifact = { id: string; name: string; description: string | null; pluginId: string; pluginName: string; yours: boolean; revisionId: string | null }
type Grant = { id: string; everyone: boolean; teamId: string | null; memberId: string | null; role: string }
type Workflow = { id: string; versionId: string; name: string; pluginId: string }
type Target = { body: Record<string, unknown>; label: string; matches(grant: Grant): boolean }

function parseArtifact(value: unknown): Artifact {
  return {
    id: requiredText(value, "connectionId"),
    name: text(value, "title"),
    description: optionalText(value, "description"),
    pluginId: text(value, "pluginId"),
    pluginName: text(value, "pluginName"),
    yours: field(value, "isOwner") === true,
    revisionId: REVISION.exec(text(value, "resourceUri"))?.[1] ?? null,
  }
}

function parseGrant(value: unknown): Grant {
  return {
    id: requiredText(value, "id"),
    everyone: field(value, "orgWide") === true,
    teamId: optionalText(value, "teamId"),
    memberId: optionalText(value, "orgMembershipId"),
    role: text(value, "role"),
  }
}

function parseWorkflow(value: unknown): Workflow {
  return { id: requiredText(value, "configObjectId"), versionId: text(value, "configObjectVersionId"), name: text(value, "title"), pluginId: text(value, "pluginId") }
}

async function artifactsOf(context: Context, session: Session): Promise<Artifact[]> {
  return items(await api(context.io, session, "GET", ARTIFACTS), "apps").map(parseArtifact)
}

function named(artifacts: Artifact[], wanted: string): Artifact[] {
  return artifacts.filter((artifact) => artifact.name.toLowerCase() === wanted.toLowerCase())
}

function artifactByIdOrName(artifacts: Artifact[], wanted: string): Artifact {
  const byId = artifacts.find((artifact) => artifact.id === wanted)
  if (byId) return byId
  const matches = named(artifacts, wanted)
  if (matches.length === 1 && matches[0]) return matches[0]
  throw new CliError(matches.length ? "ambiguous_artifact" : "unknown_artifact", matches.length
    ? `${matches.length} artifacts are named "${wanted}". Use the id from \`openwork artifacts list\`.`
    : `No artifact with the id or name "${wanted}" that you can open. Run \`openwork artifacts list\`.`)
}

function accessPath(artifact: Artifact): string {
  return `/v1/plugins/${encodeURIComponent(artifact.pluginId)}/access`
}

async function grantsOf(context: Context, session: Session, artifact: Artifact): Promise<Grant[]> {
  const answer = await api(context.io, session, "GET", accessPath(artifact))
  return items(answer, "items").filter((item) => optionalText(item, "removedAt") === null).map(parseGrant)
}

async function grantsIfAllowed(context: Context, session: Session, artifact: Artifact): Promise<Grant[] | null> {
  try {
    return await grantsOf(context, session, artifact)
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null
    throw error
  }
}

function sharedWith(details: OrgDetails, grants: Grant[] | null): string {
  if (grants === null) return "only its managers can see this"
  return describeAccess(details, {
    everyone: grants.some((grant) => grant.everyone),
    teamIds: grants.flatMap((grant) => grant.teamId ? [grant.teamId] : []),
    memberIds: grants.flatMap((grant) => grant.memberId ? [grant.memberId] : []),
  })
}

async function workflowsOf(context: Context, session: Session, artifact: Artifact): Promise<Workflow[]> {
  return items(await api(context.io, session, "GET", WORKFLOWS), "items").map(parseWorkflow).filter((workflow) => workflow.pluginId === artifact.pluginId)
}

function targetsOf(context: Context, details: OrgDetails): Target[] {
  const audience = audienceFromFlags(context, details)
  if (audience.everyone) return [{ body: { orgWide: true }, label: "everyone", matches: (grant) => grant.everyone }]
  return [
    ...audience.teams.map((team) => ({ body: { teamId: team.id }, label: `team ${team.name}`, matches: (grant: Grant) => grant.teamId === team.id })),
    ...audience.members.map((member) => ({ body: { orgMembershipId: member.id }, label: member.email, matches: (grant: Grant) => grant.memberId === member.id })),
  ]
}

function read(path: string, what: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch {
    throw new CliError("file_not_found", `Could not read ${what} ${path}.`)
  }
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const artifacts = await artifactsOf(context, session)
  if (!artifacts.length) {
    emit(context.io, context.json, { artifacts: [] }, "No artifacts you can open. Build one in chat, or deploy one with `openwork artifacts deploy <file> --name <name>`.")
    return
  }
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const byPlugin = new Map<string, Grant[] | null>()
  for (const artifact of artifacts) {
    if (!byPlugin.has(artifact.pluginId)) byPlugin.set(artifact.pluginId, await grantsIfAllowed(context, session, artifact))
  }
  const rows = artifacts.map((artifact) => ({ ...artifact, sharedWith: sharedWith(details, byPlugin.get(artifact.pluginId) ?? null) }))
  emit(context.io, context.json, { artifacts: rows },
    table(["ID", "NAME", "PLUGIN", "YOURS", "SHARED WITH"], rows.map((row) => [row.id, row.name, row.pluginName, row.yours ? "yes" : "no", row.sharedWith])))
}

export async function show(context: Context): Promise<void> {
  const wanted = oneArg(context, "artifact id or name")
  const session = await openSession(context)
  const artifact = artifactByIdOrName(await artifactsOf(context, session), wanted)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const grants = await grantsIfAllowed(context, session, artifact)
  const workflows = await workflowsOf(context, session, artifact)
  emit(context.io, context.json, { artifact, sharedWith: grants, workflows }, [
    `${artifact.name} (${artifact.id})`,
    ...(artifact.description ? [artifact.description] : []),
    `Plugin: ${artifact.pluginName} (${artifact.pluginId})`,
    `Revision: ${artifact.revisionId ?? "unknown"}`,
    `Yours: ${artifact.yours ? "yes" : "no"}`,
    `Shared with: ${sharedWith(details, grants)}`,
    `Workflows in its Plugin: ${workflows.map((workflow) => `${workflow.name} (${workflow.id})`).join(", ") || "none"}`,
  ].join("\n"))
}

export async function deploy(context: Context): Promise<void> {
  if (context.flags.storage !== undefined) throw new CliError("not_supported", NO_STORAGE)
  const path = oneArg(context, "source file")
  const name = context.flags.name?.trim()
  if (!name) throw new CliError("usage", "Name the artifact with --name <name>.")
  const reactSource = read(path, "the source file")
  if (!reactSource.trim()) throw new CliError("invalid_artifact", `${path} is empty. It must be a React component with a default export.`)
  const stylesPath = path.replace(/\.[^./\\]+$/, "") + ".css"
  const cssSource = stylesPath !== path && existsSync(stylesPath) ? read(stylesPath, "the styles file") : null
  const source = { title: name, textFallback: name, reactSource, ...(cssSource === null ? {} : { cssSource }) }
  const session = await openSession(context)
  const existing = named(await artifactsOf(context, session), name)
  if (existing.length > 1) throw new CliError("ambiguous_artifact", `${existing.length} artifacts are named "${name}". Rename one in OpenWork first; nothing was deployed.`)
  const current = existing[0]
  if (current && !current.revisionId) throw new CliError("unexpected_response", `Could not tell which revision of ${name} is current. Nothing was deployed.`)
  const method = current ? "PUT" : "POST"
  const route = current ? `${ARTIFACTS}/${encodeURIComponent(current.id)}` : ARTIFACTS
  const sent = `${path}${cssSource === null ? "" : ` and ${stylesPath}`}`
  if (context.flags.dryRun) {
    emit(context.io, context.json, {
      dryRun: true,
      request: { method, path: route, title: name, sourceBytes: Buffer.byteLength(reactSource, "utf8"), stylesBytes: cssSource === null ? 0 : Buffer.byteLength(cssSource, "utf8"), ...(current ? { expectedRevisionId: current.revisionId } : {}) },
    }, current
      ? `Would replace the source of ${name} (${current.id}) with ${sent}. The server compiles it when it is deployed.`
      : `Would publish ${sent} as a new artifact named ${name}, in a new private Plugin of the same name. The server compiles it when it is deployed.`)
    return
  }
  if (current) await confirmDestructive(context, `Replace the source of ${name}? Everyone it is shared with sees the new version.`)
  const answer = await api(context.io, session, method, route, current ? { ...source, expectedRevisionId: current.revisionId } : source)
  const deployed = { id: requiredText(answer, "appId"), name: text(answer, "title"), pluginId: text(answer, "pluginId"), revisionId: text(answer, "revisionId") }
  emit(context.io, context.json, { result: current ? "replaced" : "created", artifact: deployed }, current
    ? `Replaced the source of ${deployed.name} (${deployed.id}). It keeps its tools, saved data and sharing.`
    : [
        `Published ${deployed.name} (${deployed.id}) in a new private Plugin. Only you can open it. Share it with \`openwork artifacts grant ${deployed.id} --teams <ids-or-names>\`.`,
        `It has no tools and no saved data; build an artifact in chat to give it either. ${LIMITS}`,
      ].join("\n"))
}

export async function call(context: Context): Promise<void> {
  const wanted = oneArg(context, "artifact id or name")
  let input: unknown = {}
  if (context.flags.input !== undefined) {
    try {
      input = JSON.parse(read(context.flags.input, "the input file"))
    } catch (error) {
      if (error instanceof CliError) throw error
      throw new CliError("invalid_input", `${context.flags.input} is not valid JSON.`)
    }
  }
  const session = await openSession(context)
  const artifact = artifactByIdOrName(await artifactsOf(context, session), wanted)
  const workflows = await workflowsOf(context, session, artifact)
  if (!workflows.length) throw new CliError("no_workflow", `${artifact.name} has no Workflow to run: there is none in its Plugin, ${artifact.pluginName}, that you can use. An artifact itself is a view and cannot be called.`)
  const chosen = context.flags.workflow === undefined
    ? workflows
    : workflows.filter((workflow) => workflow.id === context.flags.workflow || workflow.name.toLowerCase() === context.flags.workflow?.toLowerCase())
  const workflow = chosen[0]
  if (!workflow || chosen.length > 1) {
    throw new CliError(workflow ? "ambiguous_workflow" : "unknown_workflow", [
      workflow ? `The Plugin of ${artifact.name} holds ${chosen.length} Workflows. Pick one with --workflow <id-or-name>:` : `No Workflow with the id or name "${context.flags.workflow}" in the Plugin of ${artifact.name}. It holds:`,
      ...workflows.map((entry) => `  ${entry.id}  ${entry.name}`),
    ].join("\n"))
  }
  const route = `${WORKFLOWS}/${encodeURIComponent(workflow.id)}/run`
  const body = { pluginId: workflow.pluginId, configObjectVersionId: workflow.versionId, input, mode: "adhoc" }
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, request: { method: "POST", path: route, body } }, `Would run the Workflow ${workflow.name} from the Plugin of ${artifact.name}, as you, with this input: ${JSON.stringify(input)}`)
    return
  }
  const answer = await api(context.io, session, "POST", route, body)
  const value = field(answer, "value")
  emit(context.io, context.json, { artifact: artifact.id, workflow: workflow.id, status: text(answer, "status"), receiptId: optionalText(answer, "receiptId"), value },
    [`Ran the Workflow ${workflow.name} as you.`, optionalText(answer, "markdown") ?? JSON.stringify(value ?? null, null, 2)].join("\n"))
}

export async function grant(context: Context): Promise<void> {
  const wanted = oneArg(context, "artifact id or name")
  const session = await openSession(context)
  const artifact = artifactByIdOrName(await artifactsOf(context, session), wanted)
  const targets = targetsOf(context, parseOrgDetails(await api(context.io, session, "GET", "/v1/org")))
  const route = accessPath(artifact)
  const requests = targets.map((target) => ({ method: "POST", path: route, body: { ...target.body, role: "viewer" } }))
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests }, `Would let ${targets.map((target) => target.label).join(", ")} open ${artifact.name}. ${WHOLE_PLUGIN}`)
    return
  }
  const grants = await grantsOf(context, session, artifact)
  const results: Array<{ target: string; result: string }> = []
  for (const [index, target] of targets.entries()) {
    if (grants.some((entry) => target.matches(entry))) {
      results.push({ target: target.label, result: "exists" })
      continue
    }
    await api(context.io, session, "POST", route, requests[index]?.body)
    results.push({ target: target.label, result: "granted" })
  }
  const changed = results.some((entry) => entry.result === "granted")
  emit(context.io, context.json, { artifact: artifact.id, pluginId: artifact.pluginId, results, changed }, [
    ...results.map((entry) => entry.result === "exists" ? `${entry.target} could already open ${artifact.name}. Nothing changed.` : `${entry.target} can now open ${artifact.name}.`),
    ...(changed ? [`${WHOLE_PLUGIN} They can open the artifact, not replace its source.`] : []),
  ].join("\n"))
}

export async function revoke(context: Context): Promise<void> {
  const wanted = oneArg(context, "artifact id or name")
  const session = await openSession(context)
  const artifact = artifactByIdOrName(await artifactsOf(context, session), wanted)
  const targets = targetsOf(context, parseOrgDetails(await api(context.io, session, "GET", "/v1/org")))
  const grants = await grantsOf(context, session, artifact)
  const found = targets.map((target) => ({ target, grants: grants.filter((entry) => target.matches(entry)) }))
  const requests = found.flatMap((entry) => entry.grants.map((item) => ({ method: "DELETE", path: `${accessPath(artifact)}/${encodeURIComponent(item.id)}` })))
  const labels = found.filter((entry) => entry.grants.length).map((entry) => entry.target.label).join(", ")
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, requests }, requests.length
      ? `Would take ${artifact.name} away from ${labels}. ${WHOLE_PLUGIN}`
      : `None of them was given ${artifact.name} directly. Nothing would change.`)
    return
  }
  if (requests.length) await confirmDestructive(context, `Take ${artifact.name} away from ${labels}? They lose everything else in its Plugin too.`)
  for (const request of requests) await api(context.io, session, "DELETE", request.path)
  const results = found.map((entry) => ({ target: entry.target.label, result: entry.grants.length ? "revoked" : "not_granted" }))
  emit(context.io, context.json, { artifact: artifact.id, pluginId: artifact.pluginId, results, changed: requests.length > 0 }, results.map((entry) => entry.result === "revoked"
    ? `${entry.target} can no longer open ${artifact.name} through this grant.`
    : `${entry.target} was not given ${artifact.name} directly. Nothing changed.`).join("\n"))
}
