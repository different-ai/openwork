import { readFile } from "node:fs/promises"
import { isDeepStrictEqual } from "node:util"
import { api, ApiError } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import {
  parseCatalogModels,
  parseCreatedModelGrant,
  parseCreatedModelGroup,
  parseModelInventory,
  parseModelProviders,
  parseOrgDetails,
  type CatalogModel,
  type CredentialSet,
  type ModelAudience,
  type ModelGrant,
  type ModelGroup,
  type ModelProfile,
  type ModelProvider,
  type OrgDetails,
} from "../den.ts"
import { audienceFromFlags, describeAudience, type Audience } from "../directory.ts"
import { CliError } from "../io.ts"
import { isRecord, text } from "../json.ts"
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

function describeModelAudience(details: OrgDetails, audience: ModelAudience): string {
  if (audience.type === "organization") return "everyone"
  if (audience.type === "team") return `team ${details.teams.find((team) => team.id === audience.teamId)?.name ?? audience.teamId ?? ""}`
  return details.members.find((member) => member.id === audience.memberId)?.email ?? audience.memberId ?? ""
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const providers = await manageableProviders(context, session)
  const grants = providers.flatMap((provider) => provider.grants.map((grant) => {
    const group = provider.groups.find((candidate) => candidate.id === grant.modelGroupId)
    return {
      id: grant.id,
      provider: provider.name,
      providerId: provider.id,
      models: group?.modelIds ?? [],
      group: group?.name ?? grant.modelGroupId,
      ...(group?.profile ? { modelProfile: group.name } : {}),
      allowedFor: describeModelAudience(details, grant.audience),
      audience: grant.audience,
    }
  }))
  emit(context.io, context.json, { providers: providers.map((provider) => ({ id: provider.id, name: provider.name, status: provider.status })), grants }, grants.length
    ? table(["GRANT ID", "PROVIDER", "MODELS", "ALLOWED FOR"], grants.map((grant) => [grant.id, grant.provider, grant.modelProfile ? `${grant.modelProfile} (profile)` : grant.models.length ? grant.models.join(", ") : grant.group, grant.allowedFor]))
    : providers.length
      ? "Nobody is allowed any model yet. Allow one with `openwork models allow <model> --everyone`."
      : "No model providers. Add one in OpenWork first; a provider's key is never passed on a command line.")
}

function providerByIdOrName<T extends Pick<ModelProvider, "id" | "providerId" | "name">>(providers: T[], wanted: string): T {
  const lower = wanted.toLowerCase()
  const found = providers.filter((provider) => provider.id === wanted || provider.providerId.toLowerCase() === lower || provider.name.toLowerCase() === lower)
  if (found.length === 1 && found[0]) return found[0]
  throw new CliError(found.length ? "ambiguous_provider" : "unknown_provider", found.length
    ? `${found.length} providers match "${wanted}". Use the id from \`openwork models list --json\`.`
    : `No model provider with the id or name "${wanted}".`)
}

export async function check(context: Context): Promise<void> {
  const filter = context.args.length ? oneArg(context, "model id or name").toLowerCase() : ""
  const session = await openSession(context)
  const inventory = parseModelInventory(await api(context.io, session, "GET", `${PROVIDERS}?scope=usable`))
  const selected = context.flags.provider ? [providerByIdOrName(inventory, context.flags.provider)] : inventory
  const providers = selected.map((provider) => ({
    ...provider,
    models: provider.models.filter((model) => !filter || [model.id, model.alias, model.name].some((part) => part.toLowerCase().includes(filter))),
  }))
  const rows = providers.flatMap((provider) => provider.models.map((model) => [
    provider.name, model.id, model.group, model.credentialSet,
    [model.deprecated && "deprecated (hidden)", model.signInRequired && "sign-in required"].filter(Boolean).join(", ") || "listed",
  ]))
  const notes = providers.flatMap((provider) => [
    ...(!provider.complete ? [`${provider.name}: incomplete inventory; missing models may still be assigned.`] : []),
    ...(provider.credentialStatus === "org_credential_missing" ? [`${provider.name}: organization credentials missing.`] : []),
    ...(provider.credentialStatus === "member_auth_required" ? [`${provider.name}: member sign-in required.`] : []),
  ])
  emit(context.io, context.json, { providers }, [
    rows.length ? table(["PROVIDER", "MODEL", "GROUP", "CREDENTIAL SET", "STATUS"], rows) : "No matching models in your gateway inventory.",
    ...notes,
    "Listed means the gateway returned the model. No inference request was sent.",
  ].join("\n"))
}

function profileEntries(providers: ModelProvider[]) {
  return providers.flatMap((provider) => provider.groups.flatMap((group) => group.profile ? [{ provider, group, profile: group.profile }] : []))
}

function selectProfile(providers: ModelProvider[], wanted: string) {
  const found = profileEntries(providers).filter(({ group }) => group.id === wanted || group.name.toLowerCase() === wanted.toLowerCase())
  if (found.length !== 1 || !found[0]) throw new CliError(found.length ? "ambiguous_profile" : "unknown_profile", "Choose one profile by id or exact name from `openwork models profiles list`.")
  return found[0]
}

export async function listProfiles(context: Context) {
  noArgs(context)
  const providers = await manageableProviders(context, await openSession(context))
  const entries = profileEntries(context.flags.provider ? [providerByIdOrName(providers, context.flags.provider)] : providers)
  const profiles = entries.map(({ provider, group, profile }) => ({ id: group.id, name: group.name, provider: provider.name, providerId: provider.id, status: group.status, ...profile }))
  emit(context.io, context.json, { profiles }, profiles.length
    ? table(["ID", "PROVIDER", "PROFILE", "BASE MODEL", "STATUS", "OPTIONS"], profiles.map((p) => [p.id, p.provider, p.name, p.model, p.status, JSON.stringify(p.options)]))
    : "No model profiles. Create one with `openwork models profiles create --file profile.json`.")
}

async function profileFile(context: Context) {
  noArgs(context)
  if (!context.flags.file) throw new CliError("usage", "Supply a profile definition with --file <json>.")
  let input: unknown
  try { input = JSON.parse(await readFile(context.flags.file, "utf8")) } catch {
    throw new CliError("invalid_profile", "Could not read the profile file as JSON.")
  }
  const name = text(input, "name").trim()
  const provider = text(input, "provider").trim()
  const model = text(input, "model").trim()
  if (!isRecord(input) || Object.keys(input).some((key) => !["name", "provider", "model", "options"].includes(key))
    || !name || name.length > 255 || !provider || !model || model.length > 255 || !isRecord(input.options) || !Object.keys(input.options).length) {
    throw new CliError("invalid_profile", "Use exactly name, provider, model and a nonempty options object.")
  }
  const options = input.options
  for (const [key, value] of Object.entries(options)) {
    if (key === "service_tier" && typeof value === "string" && ["default", "priority", "flex"].includes(value)) continue
    if (key === "max_output_tokens" && typeof value === "number" && Number.isInteger(value) && value >= 16 && value <= 1_000_000) continue
    if (isRecord(value) && Object.keys(value).length === 1) {
      if (key === "reasoning" && ["minimal", "low", "medium", "high", "xhigh", "max"].includes(text(value, "effort"))) continue
      if (key === "access_programs" && value.cyber === "daybreak_blue") continue
    }
    throw new CliError("invalid_profile", "Unsupported profile option or value. Use only supported provider options.")
  }
  return { name, provider, model, options }
}

async function saveProfile(context: Context, update: boolean) {
  const file = await profileFile(context)
  const session = await openSession(context)
  const provider = providerByIdOrName(await manageableProviders(context, session), file.provider)
  if (provider.providerId !== "openai") throw new CliError("unsupported_profile_provider", "Profiles currently support the OpenAI Responses API.")
  if (provider.modelIds.length && !provider.modelIds.includes(file.model)) throw new CliError("unknown_model", "Choose an exact base model ID configured on this provider.")
  const profile: ModelProfile = { model: file.model, options: file.options }
  const existing = provider.groups.find((group) => group.name.toLowerCase() === file.name.toLowerCase())
  if (existing && (!existing.profile || existing.profile.model !== file.model || !isDeepStrictEqual(existing.profile.options.access_programs, file.options.access_programs))) {
    throw new CliError("profile_conflict", "Use a new name to change the base model, access program or an ordinary group.")
  }
  if (update && !existing) throw new CliError("unknown_profile", "No profile with this name exists on this provider.")
  if (existing && isDeepStrictEqual(existing.profile, profile) && existing.modelIds.includes(file.model)) {
    emit(context.io, context.json, { id: existing.id, changed: false }, `Nothing to change: ${existing.name} already matches.`)
    return
  }
  if (existing && !update) throw new CliError("profile_exists", "This profile exists with different settings. Use `models profiles update --file <json>`.")
  const method = existing ? "PATCH" : "POST"
  const path = providerPath(provider, `/model-groups${existing ? `/${encodeURIComponent(existing.id)}` : ""}`)
  const body = { name: file.name, profile }
  if (dryRun(context, method, path, body)) return
  const saved = parseCreatedModelGroup(await withRecentSignIn(context, session, (fresh) => api(context.io, fresh, method, path, body)))
  if (!isDeepStrictEqual(saved.profile, profile)) throw new CliError("unexpected_response", "The gateway did not confirm the profile options.")
  emit(context.io, context.json, { id: saved.id, changed: true, ...file }, `${update ? "Updated" : "Created"} ${saved.name} (${saved.id}).`)
}

export const createProfile = (context: Context) => saveProfile(context, false)
export const updateProfile = (context: Context) => saveProfile(context, true)

export async function deleteProfile(context: Context) {
  const wanted = oneArg(context, "profile id or name")
  const session = await openSession(context)
  const providers = await manageableProviders(context, session)
  const { provider, group } = selectProfile(context.flags.provider ? [providerByIdOrName(providers, context.flags.provider)] : providers, wanted)
  if (provider.grants.some((grant) => grant.modelGroupId === group.id)) throw new CliError("profile_in_use", "Revoke this profile's grants first with `models revoke <grant-id>`.")
  const path = providerPath(provider, `/model-groups/${encodeURIComponent(group.id)}`)
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Delete ${group.name} on ${provider.name}?`)
  await withRecentSignIn(context, session, (fresh) => api(context.io, fresh, "DELETE", path))
  emit(context.io, context.json, { id: group.id, deleted: true }, `Deleted ${group.name}.`)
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

function grantAudiences(audience: Audience): GrantAudience[] {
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
export async function allow(context: Context & { flags: { strict: boolean } }): Promise<void> {
  const wanted = context.flags.modelProfile ?? oneArg(context, "model id or name")
  if (context.flags.modelProfile) noArgs(context)
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const audience = audienceFromFlags(context, details)
  const active = (await manageableProviders(context, session)).filter((provider) => provider.status === "active")
  if (!active.length) throw new CliError("no_provider", "No active model provider. Add one in OpenWork first; a provider's key is never passed on a command line.")
  const providers = context.flags.provider ? [providerByIdOrName(active, context.flags.provider)] : active
  const selected = context.flags.modelProfile ? selectProfile(providers, wanted) : undefined
  if (selected && (selected.group.status !== "active" || !selected.group.modelIds.includes(selected.profile.model))) throw new CliError("profile_unavailable", "The profile is disabled or its base model is not configured.")
  if (selected?.profile.options.access_programs && (audience.everyone || audience.teams.length)) throw new CliError("profile_member_required", "Use --members to grant a restricted profile.")
  const { provider, model } = await findModel(context, session, selected ? [selected.provider] : providers, selected?.profile.model ?? wanted)
  if (selected && model.id !== selected.profile.model) throw new CliError("profile_unavailable", "The exact base model is unavailable.")
  const warning = model.deprecated ? `${model.id} is deprecated. A grant will not make it appear in the desktop picker.` : null
  if (warning && (context.flags.strict || selected)) throw new CliError("model_deprecated", warning)
  if (warning && !context.json) context.io.err(`Warning: ${warning}`)
  const set = credentialSetFor(context, provider)
  if (selected?.profile.options.access_programs && set.credentialMode !== "org") throw new CliError("profile_credential_required", "Select an approved organization credential set for a restricted profile.")
  const existingGroup = selected?.group ?? provider.groups.find((group) => !group.profile && group.status === "active" && group.modelIds.length === 1 && group.modelIds[0] === model.id)
  const label = selected?.group.name ?? model.id
  const grantBody = (modelGroupId: string, audience: GrantAudience) => ({ modelGroupId, credentialSetId: set.id, audience, ...(selected ? { profile: true } : {}) })
  const createGroup = { name: model.name || model.id, modelIds: [model.id] }
  const missing = grantAudiences(audience).filter((target) => !provider.grants.some((grant) => grant.modelGroupId === existingGroup?.id && grant.credentialSetId === set.id && sameAudience(grant, target)))
  if (context.flags.dryRun) {
    emit(context.io, context.json, {
      dryRun: true,
      ...(warning ? { warnings: [warning] } : {}),
      requests: [
        ...(existingGroup ? [] : [{ method: "POST", path: providerPath(provider, "/model-groups"), body: createGroup }]),
        ...missing.map((target) => ({ method: "POST", path: providerPath(provider, "/access-grants"), body: grantBody(existingGroup?.id ?? "<new-model-group-id>", target) })),
      ],
    }, `Would allow ${label} (${provider.name}) for ${describeAudience(audience)}.`)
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
      grants.push(parseCreatedModelGrant(await send(providerPath(provider, "/access-grants"), grantBody(group.id, target))))
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "access_grant_exists") throw error
    }
  }
  emit(context.io, context.json, { model: model.id, ...(selected ? { modelProfile: label } : {}), provider: { id: provider.id, name: provider.name }, modelGroupId: group.id, credentialSetId: set.id, allowedFor: describeAudience(audience), grants, ...(warning ? { warnings: [warning] } : {}) },
    grants.length
      ? `Granted ${label} (${provider.name}) to ${describeAudience(audience)}.`
      : `Nothing to change: an existing grant covers ${label} for ${describeAudience(audience)}.`)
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
  const models = group?.profile ? `${group.name} (profile)` : group?.modelIds.length ? group.modelIds.join(", ") : group?.name ?? grant.modelGroupId
  const who = describeModelAudience(details, grant.audience)
  const path = providerPath(provider, `/access-grants/${encodeURIComponent(grant.id)}`)
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Stop ${who} using ${models} (${provider.name}) through this grant?`)
  await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  emit(context.io, context.json, { id: grant.id, revoked: true, models: group?.modelIds ?? [], provider: provider.name, was: who }, `Revoked: ${who} no longer get ${models} (${provider.name}) from this grant.`)
}
