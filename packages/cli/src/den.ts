import { CliError } from "./io.ts"
import { count, field, isRecord, items, optionalText, requiredText, strings, text } from "./json.ts"

export type User = { id: string; email: string; name: string | null }
export type OrgSummary = { id: string; name: string; slug: string; role: string; planTier: string; memberCount: number }
export type MyOrgs = { orgs: OrgSummary[]; activeOrgId: string | null; activeOrgSlug: string | null }
export type Member = { id: string; email: string; name: string; role: string; isOwner: boolean; joinedAt: string | null }
export type Invitation = { id: string; email: string; role: string; status: string; expiresAt: string }
export type Team = { id: string; name: string; memberIds: string[]; managedByScim: boolean; grantsOrganizationAdmin: boolean }
export type ApiKey = { id: string; name: string; type: string; scopes: string[]; areas: string[] | null; owner: string; lastUsedAt: string | null; expiresAt: string | null; createdAt: string }
export type CreatedApiKey = { id: string; name: string; type: string; scopes: string[]; areas: string[] | null; expiresAt: string | null; key: string }
export type AuditOperation = { id: string; action: string; outcome: string; origin: string; actorId: string | null; events: number; startedAt: string }
export type AuditPage = { operations: AuditOperation[]; nextCursor: string | null; snapshotAt: string }
export type OrgDetails = {
  id: string
  name: string
  slug: string
  ownerEmail: string | null
  yourRole: string
  yourPermissions: string[]
  members: Member[]
  invitations: Invitation[]
  teams: Team[]
}
export type CreatedInvitation = { invitationId: string; email: string; role: string; expiresAt: string }
export type InvitationLink = { invitationId: string; inviteLink: string; expiresAt: string }

export function parseUser(body: unknown): User {
  const user = field(body, "user")
  return { id: requiredText(user, "id"), email: requiredText(user, "email"), name: optionalText(user, "name") }
}

export function parseMyOrgs(body: unknown): MyOrgs {
  return {
    orgs: items(body, "orgs").map((org) => ({
      id: requiredText(org, "id"),
      name: text(org, "name"),
      slug: text(org, "slug"),
      role: text(org, "role"),
      planTier: text(org, "planTier"),
      memberCount: count(org, "memberCount"),
    })),
    activeOrgId: optionalText(body, "activeOrgId"),
    activeOrgSlug: optionalText(body, "activeOrgSlug"),
  }
}

export function parseOrgDetails(body: unknown): OrgDetails {
  const organization = field(body, "organization")
  const currentMember = field(body, "currentMember")
  return {
    id: requiredText(organization, "id"),
    name: text(organization, "name"),
    slug: text(organization, "slug"),
    ownerEmail: optionalText(field(organization, "owner"), "email"),
    yourRole: text(currentMember, "role"),
    yourPermissions: items(currentMember, "permissions").filter((key) => typeof key === "string"),
    members: items(body, "members").map((member) => ({
      id: requiredText(member, "id"),
      email: text(field(member, "user"), "email"),
      name: text(field(member, "user"), "name"),
      role: text(member, "effectiveRole") || text(member, "role"),
      isOwner: field(member, "isOwner") === true,
      joinedAt: optionalText(member, "joinedAt"),
    })),
    invitations: items(body, "invitations").map((invitation) => ({
      id: requiredText(invitation, "id"),
      email: text(invitation, "email"),
      role: text(invitation, "role"),
      status: text(invitation, "status"),
      expiresAt: text(invitation, "expiresAt"),
    })),
    teams: items(body, "teams").map((team) => ({
      id: requiredText(team, "id"),
      name: text(team, "name"),
      memberIds: strings(team, "memberIds"),
      managedByScim: field(team, "managedByScim") === true,
      grantsOrganizationAdmin: field(team, "grantsOrganizationAdmin") === true,
    })),
  }
}

export function parseCreatedInvitation(body: unknown): CreatedInvitation {
  return { invitationId: requiredText(body, "invitationId"), email: text(body, "email"), role: text(body, "role"), expiresAt: text(body, "expiresAt") }
}

export function parseInvitationLink(body: unknown): InvitationLink {
  return { invitationId: requiredText(body, "invitationId"), inviteLink: requiredText(body, "inviteLink"), expiresAt: text(body, "expiresAt") }
}

function areasOrNull(value: unknown): string[] | null {
  return Array.isArray(field(value, "areas")) ? strings(value, "areas") : null
}

export function parseApiKeys(body: unknown): ApiKey[] {
  return items(body, "apiKeys").map((apiKey) => ({
    id: requiredText(apiKey, "id"),
    name: text(apiKey, "name"),
    type: text(apiKey, "type"),
    scopes: strings(apiKey, "scopes"),
    areas: areasOrNull(apiKey),
    owner: text(field(apiKey, "owner"), "email"),
    lastUsedAt: optionalText(apiKey, "lastRequest"),
    expiresAt: optionalText(apiKey, "expiresAt"),
    createdAt: text(apiKey, "createdAt"),
  }))
}

export function parseCreatedApiKey(body: unknown): CreatedApiKey {
  const apiKey = field(body, "apiKey")
  return {
    id: requiredText(apiKey, "id"),
    name: text(apiKey, "name"),
    type: text(apiKey, "type"),
    scopes: strings(apiKey, "scopes"),
    areas: areasOrNull(apiKey),
    expiresAt: optionalText(apiKey, "expiresAt"),
    key: requiredText(body, "key"),
  }
}

export function parseTeamId(body: unknown): string {
  return requiredText(field(body, "team"), "id")
}

export function parseAuditPage(body: unknown): AuditPage {
  return {
    operations: items(body, "operations").map((operation) => ({
      id: requiredText(operation, "id"),
      action: text(operation, "action"),
      outcome: text(operation, "outcome"),
      origin: text(operation, "origin"),
      actorId: optionalText(field(operation, "initiatingActor"), "id"),
      events: count(operation, "eventCount"),
      startedAt: text(operation, "startedAt"),
    })),
    nextCursor: optionalText(body, "nextCursor"),
    snapshotAt: text(body, "snapshotAt"),
  }
}

export type Access = { everyone: boolean; teamIds: string[]; memberIds: string[] }
export type Connector = {
  id: string
  name: string
  url: string
  authType: string
  credentialMode: string
  connected: boolean
  setupRequired: boolean
  oauthClientRequired: boolean
  access: Access | null
}
export type CreatedConnector = Connector & { signInLink: string | null; nextStep: string | null }
export type ConnectorPreset = { id: string; name: string; description: string; url: string; authType: string; needsOAuthApp: boolean }
export type ConnectorTool = { name: string; description: string; readOnly: boolean }
export type ConnectorToolPolicy = { allDisabled: boolean; disabledTools: string[] }
export type ConnectorTools = { tools: ConnectorTool[]; policy: ConnectorToolPolicy; source?: "live" | "catalog" }

function parseAccess(value: unknown): Access | null {
  const access = field(value, "access")
  if (!isRecord(access)) return null
  return { everyone: field(access, "orgWide") === true, teamIds: strings(access, "teamIds"), memberIds: strings(access, "memberIds") }
}

export function parseConnector(body: unknown): Connector {
  return {
    id: requiredText(body, "id"),
    name: text(body, "name"),
    url: text(body, "url"),
    authType: text(body, "authType"),
    credentialMode: text(body, "credentialMode"),
    connected: field(body, "connected") === true,
    setupRequired: field(body, "setupRequired") === true,
    oauthClientRequired: field(body, "oauthClientRequired") === true,
    access: parseAccess(body),
  }
}

export function parseConnectors(body: unknown): Connector[] {
  return items(body, "connections").map(parseConnector)
}

export function parseCreatedConnector(body: unknown): CreatedConnector {
  return { ...parseConnector(body), signInLink: optionalText(field(body, "links"), "signIn"), nextStep: optionalText(body, "nextStep") }
}

export function parseConnectorPresets(body: unknown): ConnectorPreset[] {
  return items(body, "presets").map((preset) => ({
    id: requiredText(preset, "presetId"),
    name: text(preset, "displayName"),
    description: text(preset, "description"),
    url: text(preset, "url"),
    authType: text(preset, "authType"),
    needsOAuthApp: field(preset, "requiresOAuthClient") === true,
  }))
}

/** A tool is read-only only when its server says so and does not also mark it destructive. An unmarked tool counts as one that can change something. */
export function parseConnectorTools(body: unknown): ConnectorTools {
  const policy = field(body, "policy")
  const source = field(body, "source")
  return {
    tools: items(body, "tools").map((tool) => ({
      name: requiredText(tool, "name"),
      description: text(tool, "description"),
      readOnly: field(field(tool, "annotations"), "readOnlyHint") === true && field(field(tool, "annotations"), "destructiveHint") !== true,
    })),
    policy: { allDisabled: field(policy, "allDisabled") === true, disabledTools: strings(policy, "disabledTools") },
    ...(source === "live" || source === "catalog" ? { source } : {}),
  }
}

export type StoredToolRule = { subjectKind: string; subjectId: string | null; subjectName: string; toolName: string; rule: string }

export function parseToolPermissionRules(body: unknown): StoredToolRule[] {
  return items(body, "rules").map((entry) => {
    const subject = field(entry, "subject")
    return {
      subjectKind: text(subject, "kind"),
      subjectId: optionalText(subject, "id"),
      subjectName: text(subject, "name"),
      toolName: text(entry, "toolName"),
      rule: text(entry, "rule"),
    }
  })
}

export function parseWrittenToolRules(body: unknown): string {
  return text(body, "writtenRules")
}

export type SpendLimit = { timeframe: string; microUsd: number }
export type SpendAssignment = { id: string; memberId: string | null; teamId: string | null; everyone: boolean }
export type SpendPolicy = { id: string; name: string; revision: number; limits: SpendLimit[]; assignments: SpendAssignment[]; archived: boolean }
export type SpendBucket = { timeframe: string; policyName: string; allowanceMicroUsd: number; usedMicroUsd: number; remainingMicroUsd: number; resetAt: string }
export type SpendStatus = { state: string; buckets: SpendBucket[] }

export function parseSpendPolicy(body: unknown): SpendPolicy {
  return {
    id: requiredText(body, "id"),
    name: text(body, "name"),
    revision: count(body, "revision"),
    limits: items(body, "limits").map((limit) => ({ timeframe: text(limit, "timeframe"), microUsd: count(limit, "costLimitMicroUsd") })),
    assignments: items(body, "assignments").map((assignment) => ({
      id: requiredText(assignment, "id"),
      memberId: optionalText(assignment, "memberId"),
      teamId: optionalText(assignment, "teamId"),
      everyone: field(assignment, "organization") === true,
    })),
    archived: optionalText(body, "archivedAt") !== null,
  }
}

export function parseSpendPolicies(body: unknown): SpendPolicy[] {
  return items(body, "policies").map(parseSpendPolicy)
}

export function parseSpendStatus(body: unknown): SpendStatus {
  return {
    state: text(body, "state"),
    buckets: items(body, "buckets").map((bucket) => ({
      timeframe: text(bucket, "timeframe"),
      policyName: text(bucket, "policyName"),
      allowanceMicroUsd: count(bucket, "allowanceMicroUsd"),
      usedMicroUsd: count(bucket, "usedMicroUsd"),
      remainingMicroUsd: count(bucket, "remainingMicroUsd"),
      resetAt: text(bucket, "resetAt"),
    })),
  }
}

export type ModelProfile = { model: string; options: Record<string, unknown> }
export type ModelGroup = { id: string; name: string; modelIds: string[]; status: string; profile?: ModelProfile }
export type CredentialSet = { id: string; name: string; status: string; configured: boolean; credentialMode: string }
export type ModelAudience = { type: string; teamId: string | null; memberId: string | null }
export type ModelGrant = { id: string; modelGroupId: string; credentialSetId: string; audience: ModelAudience }
export type ModelProvider = { id: string; providerId: string; name: string; status: string; modelIds: string[]; groups: ModelGroup[]; credentialSets: CredentialSet[]; grants: ModelGrant[] }
export type CatalogModel = { id: string; name: string; deprecated: boolean }

function deprecatedModel(model: unknown): boolean {
  return field(field(model, "config"), "status") === "deprecated"
}

function parseModelGroup(group: unknown): ModelGroup {
  const profile = field(group, "profile")
  const result: ModelGroup = { id: requiredText(group, "id"), name: text(group, "name"), modelIds: strings(group, "modelIds"), status: text(group, "status") }
  if (profile != null) {
    const options = field(profile, "options")
    if (!isRecord(options)) throw new CliError("unexpected_response", "Invalid profile options in the provider inventory.")
    result.profile = { model: requiredText(profile, "model"), options }
  }
  return result
}

function parseModelGrant(grant: unknown): ModelGrant {
  const audience = field(grant, "audience")
  return {
    id: requiredText(grant, "id"),
    modelGroupId: text(grant, "modelGroupId"),
    credentialSetId: text(grant, "credentialSetId"),
    audience: { type: text(audience, "type"), teamId: optionalText(audience, "teamId"), memberId: optionalText(audience, "memberId") },
  }
}

export function parseModelProviders(body: unknown): ModelProvider[] {
  return items(body, "inferenceProviders").map((provider) => ({
    id: requiredText(provider, "id"),
    providerId: text(provider, "providerId"),
    name: text(provider, "name"),
    status: text(provider, "status"),
    modelIds: strings(provider, "modelIds"),
    groups: items(provider, "modelGroups").map(parseModelGroup),
    credentialSets: items(provider, "credentialSets").map((set) => ({ id: requiredText(set, "id"), name: text(set, "name"), credentialMode: text(set, "credentialMode"), status: text(set, "status"), configured: field(set, "configured") === true })),
    grants: items(provider, "accessGrants").map(parseModelGrant),
  }))
}

export function parseCatalogModels(body: unknown): CatalogModel[] {
  return items(body, "models").map((model) => ({ id: requiredText(model, "id"), name: text(model, "name"), deprecated: deprecatedModel(model) }))
}

export function parseModelInventory(body: unknown) {
  const invalid = (): never => { throw new CliError("unexpected_response", "The gateway returned an invalid model inventory.") }
  if (!Array.isArray(field(body, "inferenceProviders"))) invalid()
  return items(body, "inferenceProviders").map((provider) => {
    if (!Array.isArray(field(provider, "models"))) invalid()
    const modelRow = (model: unknown, signInRequired: boolean) => ({
      id: optionalText(model, "upstreamModelId") ?? invalid(),
      alias: optionalText(model, "id") ?? invalid(),
      name: text(model, "name"),
      group: text(model, "modelGroupName"),
      ...(field(model, "modelProfile") === true ? { modelProfile: text(model, "name") } : {}),
      credentialSet: text(model, "credentialSetName"),
      deprecated: deprecatedModel(model),
      signInRequired,
    })
    return {
      id: optionalText(provider, "id") ?? invalid(),
      providerId: text(provider, "providerId"),
      name: text(provider, "name"),
      complete: field(provider, "modelAssignmentsComplete") === true,
      credentialStatus: text(provider, "credentialStatus"),
      models: [
        ...items(provider, "models").map((model) => modelRow(model, false)),
        ...items(provider, "authorizationRequests").flatMap((request) => items(request, "models").map((model) => modelRow(model, true))),
      ],
    }
  })
}

export function parseCreatedModelGroup(body: unknown): ModelGroup {
  return parseModelGroup(field(body, "modelGroup"))
}

export function parseCreatedModelGrant(body: unknown): ModelGrant {
  return parseModelGrant(field(body, "accessGrant"))
}

export type Routine = { id: string; name: string; state: string; schedule: string; nextDueAt: string | null }
export type Agent = {
  id: string
  name: string
  state: string
  paused: boolean
  role: string | null
  owner: string | null
  routines: Routine[]
  spentMicros: number
  budgetMicros: number | null
  overBudget: boolean
}
export type AgentRun = { runId: string; status: string; routine: string }

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function clock(schedule: unknown): string {
  return `${String(count(schedule, "hour")).padStart(2, "0")}:${String(count(schedule, "minute")).padStart(2, "0")} ${text(schedule, "timezone")}`
}

/** A schedule in a few words, such as "Fri 16:00 America/New_York". */
export function describeSchedule(schedule: unknown): string {
  const kind = text(schedule, "kind")
  const days = items(schedule, "daysOfWeek").map((day) => (typeof day === "number" ? DAY_NAMES[day] ?? String(day) : String(day))).join(",")
  if (kind === "event") return "on listener events only"
  if (kind === "daily") return `daily ${clock(schedule)}`
  if (kind === "weekly") return `${days} ${clock(schedule)}`
  if (kind === "interval") return `every ${count(schedule, "everyHours")}h ${days}`.trim()
  return kind
}

export function parseRoutine(routine: unknown): Routine {
  return {
    id: requiredText(routine, "id"),
    name: text(routine, "name"),
    state: text(routine, "state"),
    schedule: describeSchedule(field(routine, "schedule")),
    nextDueAt: optionalText(routine, "nextDueAt"),
  }
}

function parseRoutineDetail(detail: unknown): Routine {
  const automation = field(detail, "automation")
  return {
    id: requiredText(automation, "id"),
    name: text(automation, "name"),
    state: text(automation, "state"),
    schedule: describeSchedule(field(field(detail, "revision"), "schedule")),
    nextDueAt: optionalText(automation, "nextDueAt"),
  }
}

export function parseRoutines(body: unknown): Routine[] {
  return items(body, "items").map(parseRoutineDetail)
}

export function parseCreatedRoutine(body: unknown): Routine {
  return parseRoutineDetail(body)
}

/** One agent, from the owner's list or the admin's: both carry the agent, its owner, its routines and what it spent. */
export function parseAgent(item: unknown): Agent {
  const agent = field(item, "agent")
  const spend = field(item, "spend")
  const budget = field(spend, "budgetMicros")
  return {
    id: requiredText(agent, "id"),
    name: text(agent, "name"),
    state: text(agent, "state"),
    paused: optionalText(agent, "pausedAt") !== null,
    role: optionalText(item, "role"),
    owner: optionalText(field(item, "owner"), "name"),
    routines: items(item, "routines").map(parseRoutine),
    spentMicros: count(spend, "monthMicros"),
    budgetMicros: typeof budget === "number" ? budget : null,
    overBudget: field(spend, "overBudget") === true,
  }
}

export function parseAgents(body: unknown): Agent[] {
  return items(body, "items").map(parseAgent)
}

export function parseAgentRun(body: unknown): AgentRun {
  const run = field(body, "run")
  return { runId: requiredText(run, "id"), status: text(run, "status"), routine: text(field(field(body, "routine"), "automation"), "name") }
}

export type Computer = {
  id: string
  kind: string
  provider: string
  label: string
  availability: string
  owner: string | null
  shared: boolean
  lastSeenAt: string | null
  canRemove: boolean
  canDisconnect: boolean
}

/** A cloud computer OpenWork runs for a member. */
export type CloudComputer = { id: string; name: string; status: string; owner: string | null; provider: string | null; lastSeenAt: string | null; size?: string | null }
export type Computers = { devices: Computer[]; cloud: CloudComputer[]; total: number }

function ownerOf(value: unknown): string | null {
  const owner = field(value, "owner")
  return optionalText(owner, "email") ?? optionalText(owner, "name")
}

export function parseComputers(body: unknown): Computers {
  const devices = items(body, "devices").map((device) => ({
    id: requiredText(device, "id"),
    kind: text(device, "kind"),
    provider: text(device, "provider"),
    label: text(device, "label"),
    availability: text(device, "availability"),
    owner: ownerOf(device),
    shared: field(device, "shared") === true,
    lastSeenAt: optionalText(device, "lastSeenAt"),
    canRemove: field(device, "canRemove") === true,
    canDisconnect: field(device, "canDisconnect") === true,
  }))
  const cloud = items(body, "instances").filter((instance) => field(instance, "destination") === "cloud").map((instance) => ({
    id: requiredText(instance, "id"),
    name: text(instance, "name"),
    status: text(instance, "status"),
    owner: ownerOf(instance),
    provider: optionalText(instance, "provider"),
    lastSeenAt: optionalText(instance, "lastSeenAt"),
    ...(field(instance, "size") === undefined ? {} : { size: optionalText(instance, "size") }),
  }))
  return { devices, cloud, total: count(body, "total") || devices.length }
}
