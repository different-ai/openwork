import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import {
  parseCatalogModels,
  parseCreatedModelGrant,
  parseCreatedModelGroup,
  parseModelProviders,
  parseOrgDetails,
  type CatalogModel,
  type CredentialSet,
  type ModelAudience,
  type ModelGrant,
  type ModelGroup,
  type ModelProvider,
  type OrgDetails,
} from "../den.ts"
import { gatewayAudience, spenderLabels, type GatewayAudience } from "./gateway-audience.ts"
import { CliError } from "../io.ts"
import { emit, table } from "../output.ts"

const PROVIDERS = "/v1/inference-providers"
const MOST_CANDIDATES_NAMED = 8
const MOST_AVAILABLE_NAMED = 12

function providerPath(provider: ModelProvider, rest = ""): string {
  return `${PROVIDERS}/${encodeURIComponent(provider.id)}${rest}`
}

async function manageableProviders(context: Context, session: Session): Promise<ModelProvider[]> {
  return parseModelProviders(await api(context.io, session, "GET", `${PROVIDERS}?scope=manageable`))
}

function describeModelAudience(details: OrgDetails, audience: ModelAudience, label: (id: string | null) => string): string {
  if (audience.type === "organization") return "everyone"
  if (audience.type === "team") return `team ${details.teams.find((team) => team.id === audience.teamId)?.name ?? audience.teamId ?? ""}`
  return label(audience.memberId)
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const providers = await manageableProviders(context, session)
  const label = await spenderLabels(context, session, details, providers.flatMap(provider => provider.grants.map(grant => grant.audience.memberId)))
  const grants = providers.flatMap((provider) => provider.grants.map((grant) => {
    const group = provider.groups.find((candidate) => candidate.id === grant.modelGroupId)
    return {
      id: grant.id,
      provider: provider.name,
      providerId: provider.id,
      models: group?.modelIds ?? [],
      group: group?.name ?? grant.modelGroupId,
      allowedFor: describeModelAudience(details, grant.audience, label),
      audience: grant.audience,
    }
  }))
  emit(context.io, context.json, { providers: providers.map((provider) => ({ id: provider.id, name: provider.name, status: provider.status })), grants }, grants.length
    ? table(["GRANT ID", "PROVIDER", "MODELS", "ALLOWED FOR"], grants.map((grant) => [grant.id, grant.provider, grant.models.length ? grant.models.join(", ") : grant.group, grant.allowedFor]))
    : providers.length
      ? "Nobody is allowed any model yet. Allow one with `openwork models allow <model> --everyone`."
      : "No model providers. Add one in OpenWork first; a provider's key is never passed on a command line.")
}

function providerByIdOrName(providers: ModelProvider[], wanted: string): ModelProvider {
  const lower = wanted.toLowerCase()
  const found = providers.filter((provider) => provider.id === wanted || provider.providerId.toLowerCase() === lower || provider.name.toLowerCase() === lower)
  if (found.length === 1 && found[0]) return found[0]
  throw new CliError(found.length ? "ambiguous_provider" : "unknown_provider", found.length
    ? `${found.length} providers match "${wanted}". Use the id from \`openwork models list --json\`.`
    : `No model provider with the id or name "${wanted}".`)
}

type Match = { provider: ModelProvider; model: CatalogModel }

function matches(candidates: Match[], wanted: string): Match[] {
  const exact = candidates.filter((candidate) => candidate.model.id === wanted)
  if (exact.length) return exact
  const lower = wanted.toLowerCase()
  return candidates.filter((candidate) => candidate.model.id.toLowerCase().includes(lower) || candidate.model.name.toLowerCase().includes(lower))
}

async function findModel(context: Context, session: Session, providers: ModelProvider[], wanted: string): Promise<Match> {
  const candidates: Match[] = []
  for (const provider of providers) {
    const models = parseCatalogModels(await api(context.io, session, "GET", providerPath(provider, "/models")))
    candidates.push(...models.map((model) => ({ provider, model })))
  }
  const found = matches(candidates, wanted)
  if (found.length === 1 && found[0]) return found[0]
  if (!found.length) {
    const available = candidates.map(({ provider, model }) => ({ provider: provider.name, id: model.id, name: model.name }))
    if (!available.length) {
      const scope = context.flags.provider && providers[0] ? providers[0].name : "this organization's active providers"
      throw new CliError("unknown_model", `No models are available from ${scope}. Run \`openwork models list\` to check providers and grants.`, { available })
    }
    const named = available.slice(0, MOST_AVAILABLE_NAMED).map(({ id, provider }) => `${id} (${provider})`).join(", ")
    const remaining = available.length - MOST_AVAILABLE_NAMED
    throw new CliError("unknown_model", `No model matches "${wanted}". Available models: ${named}${remaining > 0 ? ` and ${remaining} more` : ""}. Use an id from the list or run \`openwork models list\` to check grants.`, { available })
  }
  const named = found.slice(0, MOST_CANDIDATES_NAMED).map((candidate) => `${candidate.model.id} (${candidate.provider.name})`).join(", ")
  throw new CliError("ambiguous_model", `${found.length} models match "${wanted}": ${named}${found.length > MOST_CANDIDATES_NAMED ? ` and ${found.length - MOST_CANDIDATES_NAMED} more` : ""}. Type more of the id.`)
}

function credentialSetFor(context: Context, provider: ModelProvider): CredentialSet {
  const active = provider.credentialSets.filter((set) => set.status === "active")
  const wanted = context.flags.credentialSet
  if (wanted) {
    const found = active.filter((set) => set.id === wanted || set.name.toLowerCase() === wanted.toLowerCase())
    if (found.length === 1 && found[0]) return found[0]
    throw new CliError("unknown_credential_set", `${provider.name} has ${found.length ? "more than one" : "no"} active credential set matching "${wanted}". It has: ${active.map((set) => set.name).join(", ") || "none"}.`)
  }
  if (active.length === 1 && active[0]) return active[0]
  throw new CliError(active.length ? "credential_set_required" : "no_credential_set", active.length
    ? `${provider.name} has ${active.length} credential sets (${active.map((set) => set.name).join(", ")}). Say which pays for this with --credential-set.`
    : `${provider.name} has no credentials yet. Add them in OpenWork first; a key is never passed on a command line.`)
}

type GrantAudience = { type: "organization" } | { type: "team"; teamId: string } | { type: "member"; memberId: string }

function grantAudiences(audience: GatewayAudience): GrantAudience[] {
  if (audience.everyone) return [{ type: "organization" }]
  return [
    ...audience.teams.map((team): GrantAudience => ({ type: "team", teamId: team.id })),
    ...audience.members.map((member): GrantAudience => ({ type: "member", memberId: member.id })),
  ]
}

function sameAudience(grant: ModelGrant, wanted: GrantAudience): boolean {
  if (grant.audience.type !== wanted.type) return false
  if (wanted.type === "team") return grant.audience.teamId === wanted.teamId
  if (wanted.type === "member") return grant.audience.memberId === wanted.memberId
  return true
}

/**
 * Allow one model for an audience. Access is a link between a group of models,
 * the credentials that pay for it and an audience, so this finds or makes a
 * group that holds only this model and links it. It adds access and never
 * takes any away: what people could already use stays.
 */
export async function allow(context: Context): Promise<void> {
  const wanted = oneArg(context, "model id or name")
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const audience = await gatewayAudience(context, session, details)
  const active = (await manageableProviders(context, session)).filter((provider) => provider.status === "active")
  if (!active.length) throw new CliError("no_provider", "No active model provider. Add one in OpenWork first; a provider's key is never passed on a command line.")
  const { provider, model } = await findModel(context, session, context.flags.provider ? [providerByIdOrName(active, context.flags.provider)] : active, wanted)
  const set = credentialSetFor(context, provider)
  if (context.flags.agent && set.credentialMode !== "org") throw new CliError("agent_requires_org_credentials", "Choose an organization credential set for an agent with --credential-set.")
  const existingGroup = provider.groups.find((group) => group.status === "active" && group.modelIds.length === 1 && group.modelIds[0] === model.id)
  const createGroup = { name: model.name || model.id, modelIds: [model.id] }
  const missing = grantAudiences(audience).filter((target) => !provider.grants.some((grant) => grant.modelGroupId === existingGroup?.id && grant.credentialSetId === set.id && sameAudience(grant, target)))
  if (context.flags.dryRun) {
    emit(context.io, context.json, {
      dryRun: true,
      requests: [
        ...(existingGroup ? [] : [{ method: "POST", path: providerPath(provider, "/model-groups"), body: createGroup }]),
        ...missing.map((target) => ({ method: "POST", path: providerPath(provider, "/access-grants"), body: { modelGroupId: existingGroup?.id ?? "<new-model-group-id>", credentialSetId: set.id, audience: target } })),
      ],
    }, `Would allow ${model.id} (${provider.name}) for ${audience.label}.`)
    return
  }
  let current = session
  const send = (path: string, body: unknown) => withRecentSignIn(context, current, (fresh) => {
    current = fresh
    return api(context.io, fresh, "POST", path, body)
  })
  const group: ModelGroup = existingGroup ?? parseCreatedModelGroup(await send(providerPath(provider, "/model-groups"), createGroup))
  const grants: ModelGrant[] = []
  for (const target of missing) {
    try {
      grants.push(parseCreatedModelGrant(await send(providerPath(provider, "/access-grants"), { modelGroupId: group.id, credentialSetId: set.id, audience: target })))
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "access_grant_exists") throw error
    }
  }
  emit(context.io, context.json, { model: model.id, provider: { id: provider.id, name: provider.name }, modelGroupId: group.id, credentialSetId: set.id, allowedFor: audience.label, grants },
    grants.length
      ? `${audience.everyone ? "Everyone" : audience.label} can use ${model.id} (${provider.name}).`
      : `Nothing to change: ${audience.label} can already use ${model.id}.`)
}

/** Take back one grant from `openwork models list`. The people it covered keep whatever another grant allows them. */
export async function revoke(context: Context): Promise<void> {
  const wanted = oneArg(context, "grant id")
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const providers = await manageableProviders(context, session)
  const provider = providers.find((candidate) => candidate.grants.some((grant) => grant.id === wanted))
  const grant = provider?.grants.find((candidate) => candidate.id === wanted)
  if (!provider || !grant) throw new CliError("unknown_grant", `No grant with the id "${wanted}". Run \`openwork models list\`.`)
  const group = provider.groups.find((candidate) => candidate.id === grant.modelGroupId)
  const models = group?.modelIds.length ? group.modelIds.join(", ") : group?.name ?? grant.modelGroupId
  const who = describeModelAudience(details, grant.audience, await spenderLabels(context, session, details, [grant.audience.memberId]))
  const path = providerPath(provider, `/access-grants/${encodeURIComponent(grant.id)}`)
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Stop ${who} using ${models} (${provider.name}) through this grant?`)
  await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  emit(context.io, context.json, { id: grant.id, revoked: true, models: group?.modelIds ?? [], provider: provider.name, was: who }, `Revoked: ${who} no longer get ${models} (${provider.name}) from this grant.`)
}
