import { api } from "../api.ts"
import type { Session } from "../config.ts"
import { confirmDestructive, dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import { parseOrgDetails, parseSpendPolicies, parseSpendPolicy, parseSpendStatus, type OrgDetails, type SpendAssignment, type SpendPolicy } from "../den.ts"
import { audienceFromFlags, describeAudience, membersByIdOrEmail, type Audience } from "../directory.ts"
import { CliError } from "../io.ts"
import { microsToUsd, usdAmount, usdToMicros } from "../money.ts"
import { emit, table } from "../output.ts"

const POLICIES = "/v1/gateway/usage-limit-policies"
const TIMEFRAMES = ["day", "week", "month"]

async function activePolicies(context: Context, session: Session): Promise<SpendPolicy[]> {
  return parseSpendPolicies(await api(context.io, session, "GET", POLICIES)).filter((policy) => !policy.archived)
}

function describeLimits(policy: SpendPolicy): string {
  return policy.limits.map((limit) => `${microsToUsd(limit.microUsd)} a ${limit.timeframe}`).join(", ")
}

function describeAssignments(details: OrgDetails, policy: SpendPolicy): string {
  if (policy.assignments.some((assignment) => assignment.everyone)) return "everyone"
  const names = policy.assignments.map((assignment) => (assignment.teamId
    ? `team ${details.teams.find((team) => team.id === assignment.teamId)?.name ?? assignment.teamId}`
    : details.members.find((member) => member.id === assignment.memberId)?.email ?? assignment.memberId ?? ""))
  return names.join(", ") || "nobody"
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const limits = (await activePolicies(context, session)).map((policy) => ({ id: policy.id, name: policy.name, limits: policy.limits, appliesTo: describeAssignments(details, policy), assignments: policy.assignments }))
  emit(context.io, context.json, { limits }, limits.length
    ? table(["ID", "NAME", "EACH PERSON MAY SPEND", "APPLIES TO"], limits.map((limit) => [limit.id, limit.name, limit.limits.map((entry) => `${microsToUsd(entry.microUsd)} a ${entry.timeframe}`).join(", "), limit.appliesTo]))
    : "No spending limits. Set one with `openwork limits set <amount> --per week --everyone`.")
}

type Target = { body: { organization: true } | { teamId: string } | { memberId: string }; alreadyThere(assignment: SpendAssignment): boolean }

function targets(audience: Audience): Target[] {
  if (audience.everyone) return [{ body: { organization: true }, alreadyThere: (assignment) => assignment.everyone }]
  return [
    ...audience.teams.map((team): Target => ({ body: { teamId: team.id }, alreadyThere: (assignment) => assignment.teamId === team.id })),
    ...audience.members.map((member): Target => ({ body: { memberId: member.id }, alreadyThere: (assignment) => assignment.memberId === member.id })),
  ]
}

/**
 * Cap what each person may spend on models in a day, week or month. The limit
 * is one person's own allowance, not a pot the audience shares. Setting the
 * same amount again for more people adds them to the limit that already exists.
 */
export async function set(context: Context): Promise<void> {
  const amount = usdAmount(oneArg(context, "amount in dollars"))
  const per = context.flags.per
  if (!per || !TIMEFRAMES.includes(per)) throw new CliError("usage", "Say how often the amount renews: --per day, --per week or --per month.")
  const session = await openSession(context)
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const audience = audienceFromFlags(context, details)
  const name = context.flags.name ?? `$${amount} per ${per}`
  const create = { name, limits: [{ timeframe: per, costUsd: amount }] }
  const wantedMicros = usdToMicros(amount)
  const existing = (await activePolicies(context, session)).find((policy) => policy.name === name)
  if (existing && !(existing.limits.length === 1 && existing.limits[0]?.timeframe === per && existing.limits[0].microUsd === wantedMicros)) {
    throw new CliError("limit_name_taken", `A limit named "${name}" already exists with different amounts (${describeLimits(existing)}). Pass another --name, or remove it with \`openwork limits remove ${existing.id}\`.`)
  }
  const missing = targets(audience).filter((target) => !existing?.assignments.some(target.alreadyThere))
  if (context.flags.dryRun) {
    const assignmentPath = `${POLICIES}/${existing ? encodeURIComponent(existing.id) : "<new-limit-id>"}/assignments`
    emit(context.io, context.json, {
      dryRun: true,
      requests: [...(existing ? [] : [{ method: "POST", path: POLICIES, body: create }]), ...missing.map((target) => ({ method: "POST", path: assignmentPath, body: target.body }))],
    }, `Would ${existing ? `add ${describeAudience(audience)} to` : "create"} the limit "${name}"${existing ? "" : ` for ${describeAudience(audience)}`}.`)
    return
  }
  let current = session
  const send = (path: string, body: unknown) => withRecentSignIn(context, current, (fresh) => {
    current = fresh
    return api(context.io, fresh, "POST", path, body)
  })
  let policy = existing ?? parseSpendPolicy(await send(POLICIES, create))
  for (const target of missing) policy = parseSpendPolicy(await send(`${POLICIES}/${encodeURIComponent(policy.id)}/assignments`, target.body))
  emit(context.io, context.json, { id: policy.id, name: policy.name, limits: policy.limits, appliesTo: describeAudience(audience), created: !existing, added: missing.length },
    missing.length || !existing
      ? `${describeAudience(audience) === "everyone" ? "Everyone" : describeAudience(audience)} may spend $${amount} a ${per} each (${policy.id}).`
      : `Nothing to change: "${name}" already applies to ${describeAudience(audience)}.`)
}

function policyByIdOrName(policies: SpendPolicy[], wanted: string): SpendPolicy {
  const byId = policies.find((policy) => policy.id === wanted)
  if (byId) return byId
  const named = policies.filter((policy) => policy.name.toLowerCase() === wanted.toLowerCase())
  if (named.length === 1 && named[0]) return named[0]
  throw new CliError(named.length ? "ambiguous_limit" : "unknown_limit", named.length
    ? `${named.length} limits are named "${wanted}". Use the id from \`openwork limits list\`.`
    : `No limit with the id or name "${wanted}". Run \`openwork limits list\`.`)
}

export async function remove(context: Context): Promise<void> {
  const wanted = oneArg(context, "limit id or name")
  const session = await openSession(context)
  const policy = policyByIdOrName(await activePolicies(context, session), wanted)
  const path = `${POLICIES}/${encodeURIComponent(policy.id)}/archive`
  const body = { revision: policy.revision }
  if (dryRun(context, "POST", path, body)) return
  await confirmDestructive(context, `Remove the limit "${policy.name}" (${describeLimits(policy)})? The people it applies to can spend without it.`)
  await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, body))
  emit(context.io, context.json, { id: policy.id, name: policy.name, removed: true }, `Removed the limit "${policy.name}".`)
}

const STATES: Record<string, string> = { unlimited: "no limit", within_limit: "within the limit", over_limit: "over the limit", blocked: "stopped at the limit" }

/** What you, or a member you name, have spent against each limit that applies. */
export async function usage(context: Context): Promise<void> {
  const [wanted, ...rest] = context.args
  if (rest.length) throw new CliError("usage", "Expected at most one member id or email.")
  const session = await openSession(context)
  const member = wanted ? membersByIdOrEmail(parseOrgDetails(await api(context.io, session, "GET", "/v1/org")), [wanted])[0] : undefined
  const status = parseSpendStatus(await api(context.io, session, "GET", member ? `/v1/gateway/usage-limits/members/${encodeURIComponent(member.id)}` : "/v1/gateway/usage-limits/me"))
  const who = member ? member.email : "You"
  emit(context.io, context.json, { member: member ? { id: member.id, email: member.email } : null, ...status }, [
    `${who}: ${STATES[status.state] ?? status.state}.`,
    ...(status.buckets.length ? [table(["LIMIT", "PER", "SPENT", "ALLOWED", "LEFT", "RENEWS"], status.buckets.map((bucket) => [bucket.policyName, bucket.timeframe, microsToUsd(bucket.usedMicroUsd), microsToUsd(bucket.allowanceMicroUsd), microsToUsd(bucket.remainingMicroUsd), bucket.resetAt.slice(0, 10)]))] : []),
  ].join("\n"))
}
