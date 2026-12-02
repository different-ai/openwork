import { createHash } from "node:crypto"
import { appLogger } from "./observability/logger.js"
import { captureException } from "./observability/runtime.js"

export type LinearConfig = {
  apiKey?: string
  teamId?: string
  apiBase: string
  completedStateId?: string
}

export type LinearIssue = {
  id: string
  identifier?: string
  url?: string
}

export type CreateLinearIssueInput = {
  title: string
  description: string
  teamId?: string
  stateId?: string
  labelIds?: string[]
  priority?: number
}

export type CompleteLinearIssueInput = {
  issueId: string
  completedStateId?: string
}

const logger = appLogger.child({ component: "linear" })

const ISSUE_CREATE_MUTATION = `
mutation OpenWorkIssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue {
      id
      identifier
      url
    }
  }
}`

const ISSUE_COMPLETE_MUTATION = `
mutation OpenWorkIssueComplete($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) {
    success
    issue {
      id
      identifier
      url
    }
  }
}`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined
}

function parseJson(text: string): unknown {
  if (!text.trim()) {
    return null
  }
  return JSON.parse(text)
}

function graphqlErrorMessages(payload: unknown) {
  if (!isRecord(payload) || !Array.isArray(payload.errors)) {
    return []
  }

  const messages: string[] = []
  for (const error of payload.errors) {
    if (isRecord(error) && typeof error.message === "string" && error.message.trim()) {
      messages.push(error.message)
    }
  }
  return messages
}

function recordField(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key]
  return isRecord(value) ? value : null
}

function parseLinearIssue(value: unknown): LinearIssue | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) {
    return null
  }

  return {
    id: value.id,
    identifier: optionalString(value.identifier),
    url: optionalString(value.url),
  }
}

function graphqlRequest(apiKey: string, query: string, variables: Record<string, unknown>) {
  return {
    method: "POST",
    headers: { Authorization: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  }
}

async function linearGraphql(config: LinearConfig, query: string, variables: Record<string, unknown>) {
  const apiKey = config.apiKey?.trim()
  if (!apiKey) {
    throw new Error("LINEAR_API_KEY is not configured")
  }

  const apiBase = config.apiBase.trim()
  if (!apiBase) {
    throw new Error("LINEAR_API_BASE is empty")
  }

  const response = await fetch(apiBase, graphqlRequest(apiKey, query, variables))
  const text = await response.text()
  const payload = parseJson(text)

  if (!response.ok) {
    throw new Error(`Linear GraphQL request failed (${response.status}): ${text.slice(0, 400)}`)
  }

  const errors = graphqlErrorMessages(payload)
  if (errors.length > 0) {
    throw new Error(`Linear GraphQL error: ${errors.join("; ")}`)
  }

  return payload
}

async function createLinearIssueStrict(input: CreateLinearIssueInput & { teamId: string }, config: LinearConfig) {
  const issueInput: Record<string, unknown> = {
    teamId: input.teamId,
    title: input.title,
    description: input.description,
  }
  if (input.stateId) {
    issueInput.stateId = input.stateId
  }
  if (input.labelIds?.length) {
    issueInput.labelIds = input.labelIds
  }
  if (input.priority !== undefined) {
    issueInput.priority = input.priority
  }

  const payload = await linearGraphql(config, ISSUE_CREATE_MUTATION, { input: issueInput })
  const data = recordField(isRecord(payload) ? payload : null, "data")
  const issueCreate = recordField(data, "issueCreate")
  if (issueCreate?.success !== true) {
    throw new Error("Linear did not create the issue")
  }
  return parseLinearIssue(issueCreate.issue)
}

async function completeLinearIssueStrict(input: { issueId: string; completedStateId: string }, config: LinearConfig) {
  const payload = await linearGraphql(config, ISSUE_COMPLETE_MUTATION, {
    id: input.issueId,
    input: { stateId: input.completedStateId },
  })
  const data = recordField(isRecord(payload) ? payload : null, "data")
  const issueUpdate = recordField(data, "issueUpdate")
  return issueUpdate?.success === true
}

export async function createLinearIssue(input: CreateLinearIssueInput, config: LinearConfig): Promise<LinearIssue | null> {
  const teamId = input.teamId ?? config.teamId
  if (!config.apiKey || !teamId) {
    return null
  }

  try {
    return await createLinearIssueStrict({ ...input, teamId }, config)
  } catch (error) {
    logger.error("failed to create Linear issue", { error })
    captureException(error, { component: "linear" })
    return null
  }
}

export async function completeLinearIssue(input: CompleteLinearIssueInput, config: LinearConfig) {
  const issueId = input.issueId.trim()
  const completedStateId = input.completedStateId ?? config.completedStateId
  if (!config.apiKey || !completedStateId || !issueId) {
    return false
  }

  try {
    return await completeLinearIssueStrict({ issueId, completedStateId }, config)
  } catch (error) {
    logger.warn("failed to complete Linear issue", { error, issue_id: issueId })
    return false
  }
}

export type LinearTeam = { id: string; key: string; name: string }
export type RoutedLinearIssue = Required<LinearIssue>

export class LinearDeliveryError extends Error {
  constructor(readonly outcome: "transient" | "permanent", message: string) {
    super(message)
    this.name = "LinearDeliveryError"
  }
}

export function deterministicLinearId(key: string) {
  const hash = createHash("sha256").update(key).digest("hex")
  const variant = ((Number.parseInt(hash[16], 16) & 3) | 8).toString(16)
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

type RoutingConfig = Pick<LinearConfig, "apiKey" | "apiBase">
type GraphqlError = { message?: unknown; path?: unknown; extensions?: unknown }

function errorCodes(error: GraphqlError) {
  const extensions = isRecord(error.extensions) ? error.extensions : {}
  return [extensions.code, extensions.type, extensions.statusCode, extensions.status]
    .map((value) => String(value).toLowerCase().replace(/[\s_-]+/g, ""))
}

function isMissingEntity(error: GraphqlError, field: string) {
  if (!Array.isArray(error.path) || error.path[0] !== field) return false
  return errorCodes(error).some((code) => code === "notfound" || code === "entitynotfound" || code === "404") ||
    [error.message, isRecord(error.extensions) ? error.extensions.userPresentableMessage : undefined].some((message) =>
      typeof message === "string" && /\b(?:(?:entity|issue|comment) (?:was )?not found|could not find referenced)\b/i.test(message))
}

function routingError(kind: "transient" | "permanent", message: string): never {
  throw new LinearDeliveryError(kind, message)
}

function routedIssue(value: unknown) {
  const issue = parseLinearIssue(value)
  if (!issue?.identifier || !issue.url) return routingError("transient", "Invalid Linear issue response")
  return { id: issue.id, identifier: issue.identifier, url: issue.url }
}

export function createLinearRoutingClient(config: RoutingConfig, linearFetch: typeof fetch = fetch) {
  async function graphql(query: string, variables: Record<string, unknown>, lookup?: "issue" | "comment") {
    const apiKey = config.apiKey?.trim()
    if (!apiKey || !config.apiBase.trim()) return routingError("permanent", "Linear is not configured")
    let response: Response
    try {
      response = await linearFetch(config.apiBase.trim(), {
        ...graphqlRequest(apiKey, query, variables),
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      return routingError("transient", "Linear request unavailable")
    }
    if (response.status === 429 || response.status >= 500) return routingError("transient", `Linear HTTP ${response.status}`)
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      return routingError(response.ok ? "transient" : "permanent", `Invalid Linear response (HTTP ${response.status})`)
    }
    const errors = isRecord(payload) && Array.isArray(payload.errors) ? payload.errors.filter(isRecord) : []
    if (errors.length && errors.every((error) => errorCodes(error).some((code) =>
      ["ratelimited", "ratelimitexceeded", "internalservererror", "serviceunavailable", "429", "500", "502", "503", "504"].includes(code)))) {
      return routingError("transient", "Linear GraphQL temporarily unavailable")
    }
    if (lookup && (response.ok || response.status === 400 || response.status === 404) &&
      errors.length && errors.every((error) => isMissingEntity(error, lookup))) return { [lookup]: null }
    if (!response.ok) return routingError("permanent", `Linear HTTP ${response.status}`)
    if (errors.length) return routingError("permanent", "Linear GraphQL request rejected")
    const data = recordField(isRecord(payload) ? payload : null, "data")
    if (!data) return routingError("transient", "Missing Linear GraphQL data")
    return data
  }

  async function* collection(query: string, field: string, variables: Record<string, unknown> = {}) {
    let after: string | undefined
    const visited = new Set<string>()
    while (true) {
      const page = recordField(await graphql(query, { ...variables, after }), field)
      if (!Array.isArray(page?.nodes)) return routingError("transient", "Missing Linear collection")
      yield* page.nodes.filter(isRecord)
      const pageInfo = recordField(page, "pageInfo")
      if (pageInfo?.hasNextPage !== true) return
      const next = optionalString(pageInfo.endCursor)
      if (!next || visited.has(next)) return routingError("transient", "Invalid Linear pagination")
      visited.add(next)
      after = next
    }
  }

  async function listTeams(): Promise<LinearTeam[]> {
    const teams: LinearTeam[] = []
    for await (const team of collection(`query OpenWorkLinearTeams($after: String) {
      teams(after: $after) { nodes { id key name } pageInfo { hasNextPage endCursor } }
    }`, "teams")) {
      const id = optionalString(team.id)
      const key = optionalString(team.key)
      const name = optionalString(team.name)
      if (id && key && name) teams.push({ id, key, name })
    }
    return teams
  }

  async function findLabel(teamId: string, name: string) {
    for await (const label of collection(`query OpenWorkLinearLabel($after: String, $filter: IssueLabelFilter!) {
      issueLabels(after: $after, filter: $filter) {
        nodes { id team { id } retiredAt }
        pageInfo { hasNextPage endCursor }
      }
    }`, "issueLabels", { filter: { name: { eqIgnoreCase: name }, isGroup: { eq: false },
      or: [{ team: { null: true } }, { team: { id: { eq: teamId } } }] } })) {
      const id = optionalString(label.id)
      if (id && !label.retiredAt && (label.team === null || recordField(label, "team")?.id === teamId)) return id
    }
    return undefined
  }

  async function ensureLabel(teamId: string, name: string): Promise<string> {
    const existing = await findLabel(teamId, name)
    if (existing) return existing
    try {
      const data = await graphql(`mutation OpenWorkLinearLabelCreate($input: IssueLabelCreateInput!) {
        issueLabelCreate(input: $input) { success issueLabel { id } }
      }`, { input: { teamId, name, id: deterministicLinearId(`openwork:linear-label:${teamId}:${name.toLowerCase()}`) } })
      const created = recordField(data, "issueLabelCreate")
      if (created?.success === false) return routingError("permanent", "Linear rejected label creation")
      const id = optionalString(recordField(created, "issueLabel")?.id)
      if (created?.success !== true || !id) return routingError("transient", "Missing Linear label creation response")
      return id
    } catch (error) {
      if (error instanceof LinearDeliveryError && error.outcome === "permanent") {
        const concurrent = await findLabel(teamId, name)
        if (concurrent) return concurrent
      }
      throw error
    }
  }

  const labels = new Map<string, Promise<string>>()
  function ensureLinearLabels(teamId: string, names: readonly string[]) {
    return Promise.all(names.map((name) => {
      const key = `${teamId}:${name.toLowerCase()}`
      const existing = labels.get(key)
      if (existing) return existing
      const pending = ensureLabel(teamId, name).catch((error: unknown) => {
        labels.delete(key)
        throw error
      })
      labels.set(key, pending)
      return pending
    }))
  }

  async function ensureIssue(id: string, input: () => Promise<CreateLinearIssueInput & { teamId: string }>) {
    const found = await graphql(`query OpenWorkLinearIssue($id: String!) {
      issue(id: $id) { id identifier url }
    }`, { id }, "issue")
    if (found.issue !== null) return routedIssue(found.issue)
    const data = await graphql(ISSUE_CREATE_MUTATION, { input: { ...await input(), id } })
    const result = recordField(data, "issueCreate")
    if (result?.success === false) return routingError("permanent", "Linear rejected issue creation")
    return routedIssue(result?.success === true ? result.issue : null)
  }

  async function ensureComment(input: { id: string; issueId: string; body: string }) {
    const found = await graphql(`query OpenWorkLinearComment($id: String!) {
      comment(id: $id) { id }
    }`, { id: input.id }, "comment")
    if (recordField(found, "comment")?.id === input.id) return
    if (found.comment !== null) return routingError("transient", "Invalid Linear comment response")
    const data = await graphql(`mutation OpenWorkLinearCommentCreate($input: CommentCreateInput!) {
      commentCreate(input: $input) { success }
    }`, { input })
    const result = recordField(data, "commentCreate")
    if (result?.success === false) return routingError("permanent", "Linear rejected comment creation")
    if (result?.success !== true) return routingError("transient", "Missing Linear comment creation response")
  }

  return { listTeams, ensureLinearLabels, ensureIssue, ensureComment }
}

export type LinearRoutingClient = ReturnType<typeof createLinearRoutingClient>
