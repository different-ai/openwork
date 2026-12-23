import { api, ApiError } from "../api.ts"
import { noArgs, oneArg, openSession, splitList, withRecentSignIn, type Context } from "../context.ts"
import { parseOrgDetails } from "../den.ts"
import { membersByIdOrEmail, teamByIdOrName } from "../directory.ts"
import { CliError } from "../io.ts"
import { field, optionalText, requiredText } from "../json.ts"
import { microsToUsd } from "../money.ts"
import { emit } from "../output.ts"

const PATH = "/v1/org/model-preferences"
const EXPERIENCES = {
  workbot: "Workbot",
  slack: "Slack",
  desktop: "Desktop (new chats)",
  "agent-chat": "Personal agent chat",
  routine: "Routines",
} as const
const STATUSES = ["selected", "blocked", "unverified", "off", "setup", "legacy"] as const
const SOURCES = ["team", "organization", "legacy"] as const

type Experience = keyof typeof EXPERIENCES
type DefaultContext = Context & { flags: { strict: boolean; inherit: boolean; allowBlocked: boolean } }

function isExperience(value: unknown): value is Experience {
  return typeof value === "string" && Object.hasOwn(EXPERIENCES, value)
}

function experienceFromFlag(context: Context): Experience | undefined {
  const value = context.flags.for
  if (value === undefined || isExperience(value)) return value
  throw new CliError("usage", `Unknown experience "${value}". Choose one with --for: ${Object.keys(EXPERIENCES).join(", ")}.`)
}

function invalidReport(): never {
  throw new CliError("unexpected_response", "The API returned an invalid model preference report.")
}

function rows(value: unknown, key: string): unknown[] {
  const entries = field(value, key)
  return Array.isArray(entries) ? entries : invalidReport()
}

function enumField<T extends string>(value: unknown, key: string, choices: readonly T[]): T {
  return choices.find((choice) => choice === field(value, key)) ?? invalidReport()
}

function nonnegativeInteger(value: unknown, key: string): number {
  const found = field(value, key)
  return typeof found === "number" && Number.isSafeInteger(found) && found >= 0 ? found : invalidReport()
}

function booleanField(value: unknown, key: string): boolean {
  const found = field(value, key)
  return typeof found === "boolean" ? found : invalidReport()
}

function parseDecision(value: unknown) {
  const experience = field(value, "experience")
  if (!isExperience(experience)) return invalidReport()
  const selected = field(value, "selected")
  const spend = field(value, "spend")
  const teamName = optionalText(value, "teamName")
  const reason = optionalText(value, "reason")
  return {
    experience,
    source: enumField(value, "source", SOURCES),
    teamConflict: booleanField(value, "teamConflict"),
    ...(teamName === null ? {} : { teamName }),
    status: enumField(value, "status", STATUSES),
    selected: selected === null ? null : { providerId: requiredText(selected, "providerId"), modelId: requiredText(selected, "modelId") },
    skipped: rows(value, "skipped").map((entry) => ({ modelId: requiredText(entry, "modelId"), reason: requiredText(entry, "reason") })),
    ...(reason === null ? {} : { reason }),
    ...(spend === undefined ? {} : { spend: {
      state: enumField(spend, "state", ["ok", "blocked", "unverified"] as const),
      buckets: rows(spend, "buckets").map((bucket) => ({
        name: requiredText(bucket, "name"),
        timeframe: requiredText(bucket, "timeframe"),
        usedMicroUsd: nonnegativeInteger(bucket, "usedMicroUsd"),
        allowanceMicroUsd: nonnegativeInteger(bucket, "allowanceMicroUsd"),
        hardLimit: booleanField(bucket, "hardLimit"),
      })),
    } }),
  }
}

function parseReport(value: unknown) {
  const saved = field(value, "saved") === undefined ? undefined : booleanField(value, "saved")
  return {
    members: rows(value, "members").map((member) => ({
      memberId: requiredText(member, "memberId"),
      email: requiredText(member, "email"),
      decisions: rows(member, "decisions").map(parseDecision),
      ...(field(member, "previous") === undefined ? {} : { previous: parseDecision(field(member, "previous")) }),
    })),
    ...(saved === undefined ? {} : { saved }),
  }
}

type Decision = ReturnType<typeof parseDecision>
type Report = ReturnType<typeof parseReport>

function outcome(decision: Decision): string {
  if (decision.status === "selected") return decision.skipped.length ? "fallback" : "first choice"
  if (decision.status === "off") return "excluded (off)"
  return decision.status === "legacy" ? "inherited" : decision.status
}

function readableReason(reason: string): string {
  return reason.replaceAll("_", " ")
}

function details(decision: Decision, previous?: Decision): string[] {
  const source = decision.source === "team" ? `team${decision.teamName ? ` ${decision.teamName}` : ""}` : decision.source
  const { selected, spend } = decision
  const modelLabel = (item: Decision) => item.selected
    ? `${item.selected.modelId} (${item.selected.providerId})${item.status === "legacy" ? " [inherited, unverified]" : ""}`
    : outcome(item)
  return [
    ...(previous ? [`${modelLabel(previous)} → ${modelLabel(decision)}`] : selected ? [modelLabel(decision)] : []),
    `Source: ${source}${decision.teamConflict ? " (conflicting team defaults)" : ""}`,
    ...decision.skipped.map(({ modelId, reason }) => `${modelId} skipped: ${readableReason(reason)}`),
    ...(spend ? [
      `Gateway budget: ${spend.state === "ok" ? "within limits" : spend.state}`,
      ...spend.buckets.map((bucket) => `${bucket.name} (${bucket.hardLimit ? "hard limit" : "soft limit"}): ${microsToUsd(bucket.usedMicroUsd)} of ${microsToUsd(bucket.allowanceMicroUsd)} used per ${bucket.timeframe} · ${microsToUsd(Math.max(0, bucket.allowanceMicroUsd - bucket.usedMicroUsd))} left`),
    ] : []),
  ]
}

function nextStep(decision: Decision): string | undefined {
  if (decision.reason === "budget_exhausted") return "Review the applicable limit with `openwork limits usage` for the affected member."
  if (decision.reason === "team_conflict") return "Align the team defaults or set an organization default for this experience."
  if (decision.reason === "no_usable_model") return "Use the skipped reasons below to check grants, model support, and credentials, or choose a model these members can use."
  if (decision.status === "unverified") return "Check the service named in the reason and run `openwork models validate` again."
  return undefined
}

function groupedReport(report: Report): string {
  const sections = new Map<Experience, { email: string; decision: Decision; previous?: Decision }[]>()
  for (const member of report.members) {
    for (const decision of member.decisions) {
      const list = sections.get(decision.experience) ?? []
      list.push({ email: member.email || member.memberId, decision, ...(member.previous ? { previous: member.previous } : {}) })
      sections.set(decision.experience, list)
    }
  }
  if (!sections.size) return "No member decisions to report."
  return [...sections].map(([experience, entries]) => {
    const counts = ["first choice", "fallback", "excluded (off)", "setup", "blocked", "unverified", "inherited"]
      .map((name) => `${entries.filter(({ decision }) => outcome(decision) === name).length} ${name}`).join(" · ")
    const groups = new Map<string, typeof entries>()
    for (const entry of entries) {
      const key = `${outcome(entry.decision)}${entry.decision.reason ? ` — ${readableReason(entry.decision.reason)}` : ""}`
      const group = groups.get(key) ?? []
      group.push(entry)
      groups.set(key, group)
    }
    return [EXPERIENCES[experience], counts, ...[...groups].flatMap(([group, members]) => {
      const fix = members[0] && nextStep(members[0].decision)
      return [
        `  ${members.length} ${group}${fix ? `. ${fix}` : ""}`,
        ...members.map(({ email, decision, previous }) => `    ${email} · ${details(decision, previous).join(" · ")}`),
      ]
    })].join("\n")
  }).join("\n\n")
}

function blockedChange(report: Report): CliError {
  return new CliError("blocked_members", "Not saved: some member results are blocked or unverified. Fix the reported issues, or pass --allow-blocked to acknowledge them.", { report })
}

export async function setDefault(context: DefaultContext): Promise<void> {
  const experience = experienceFromFlag(context)
  if (!experience) throw new CliError("usage", "Choose an experience with --for.")
  const { strict, inherit, allowBlocked, everyone, dryRun } = context.flags
  const models = context.args
  if (inherit && models.length) throw new CliError("usage", "Pass model IDs or --inherit, not both.")
  if (strict && models.length !== 1) throw new CliError("usage", "--strict requires exactly one model.")
  if (!inherit && !models.length) throw new CliError("usage", "Pass at least one model ID, or use --inherit to reset the default.")
  if (models.length > 10 || new Set(models).size !== models.length || models.some((id) => !id || id !== id.trim())) {
    throw new CliError("usage", "Pass up to 10 unique, nonempty model IDs.")
  }
  const names = splitList(context.flags.teams)
  if (everyone ? context.flags.teams !== undefined : names.length === 0) {
    throw new CliError("usage", "Choose exactly one audience: --everyone or --teams <ids-or-names>.")
  }
  const session = await openSession(context)
  const org = everyone ? null : parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  const teams = org ? names.map((name) => teamByIdOrName(org, name)) : []
  const teamIds = [...new Set(teams.map((team) => team.id))]
  const audience = everyone ? "everyone" : [...new Set(teams.map((team) => team.name))].join(", ")
  const body = { experience, teamIds, models, ...(allowBlocked ? { allowBlocked } : {}) }
  let current = session
  const send = (method: "POST" | "PUT", path: string) => withRecentSignIn(context, current, (fresh) => {
    current = fresh
    return api(context.io, fresh, method, path, body)
  })
  const preview = parseReport(await send("POST", `${PATH}/preview`))
  const summary = `${EXPERIENCES[experience]} for ${audience}: ${inherit ? "inherit the default" : models.join(" → ")}`
  const previewText = `Preview: ${summary}\n${groupedReport(preview)}\nOther experiences are unchanged.`
  if (dryRun) {
    emit(context.io, context.json, { ...preview, dryRun: true }, `${previewText}\nNothing saved (--dry-run).`)
    return
  }
  if (!context.json) context.io.err(previewText)
  if (!allowBlocked && preview.members.some(({ decisions }) => decisions.some(({ status }) => status === "blocked" || status === "unverified"))) {
    throw blockedChange(preview)
  }
  let result: Report
  try {
    result = parseReport(await send("PUT", PATH))
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "blocked_members") throw error
    const latest = parseReport(field(error.details, "report"))
    if (!context.json) context.io.err(`Updated preview:\n${groupedReport(latest)}`)
    throw blockedChange(latest)
  }
  emit(context.io, context.json, { ...result, preview }, `Saved: ${summary}.`)
}

function filterQuery(experience: Experience | undefined): string {
  return experience === undefined ? "" : `?experience=${encodeURIComponent(experience)}`
}

export async function explain(context: Context): Promise<void> {
  const wanted = oneArg(context, "member id or email")
  const query = filterQuery(experienceFromFlag(context))
  const session = await openSession(context)
  const memberId = wanted.includes("@")
    ? membersByIdOrEmail(parseOrgDetails(await api(context.io, session, "GET", "/v1/org")), [wanted])[0]?.id
    : wanted
  if (!memberId) throw new CliError("member_not_found", `No organization member matches ${wanted}.`)
  const report = parseReport(await withRecentSignIn(context, session, (current) => api(context.io, current, "GET", `${PATH}/members/${encodeURIComponent(memberId)}${query}`)))
  const readable = report.members.flatMap((member) => [
    member.email || member.memberId,
    ...member.decisions.flatMap((decision) => [
      `  ${EXPERIENCES[decision.experience]}: ${outcome(decision)}${decision.reason ? ` — ${readableReason(decision.reason)}` : ""}`,
      ...details(decision).map((line) => `    ${line}`),
    ]),
  ]).join("\n")
  emit(context.io, context.json, report, readable || "No member decisions to report.")
}

export async function validate(context: Context): Promise<void> {
  noArgs(context)
  const query = filterQuery(experienceFromFlag(context))
  const session = await openSession(context)
  const report = parseReport(await withRecentSignIn(context, session, (current) => api(context.io, current, "GET", `${PATH}/validate${query}`)))
  emit(context.io, context.json, report, groupedReport(report))
}
