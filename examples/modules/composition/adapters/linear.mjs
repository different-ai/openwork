import { check, Fault, fingerprint, readJson, z } from "../../../../packages/module-host/index.mjs"

const target = "https://api.linear.app/graphql"
const issue = z.object({
  id: z.uuid(), title: z.string().min(1).max(512), updatedAt: z.iso.datetime({ offset: true }),
  team: z.object({ id: z.uuid() }), state: z.object({ id: z.uuid() }),
})
const team = z.object({ id: z.uuid(), issues: z.object({ nodes: z.array(issue).max(50) }) })
const config = z.strictObject({
  teamId: z.uuid(),
  columns: z.array(z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(100) })).min(1).max(32),
  apiKey: z.string().regex(/^[!-~]{8,512}$/), writable: z.boolean().default(false),
})
const fields = "id title updatedAt team { id } state { id }"
const listQuery = `query Board($team: String!) {
  team(id: $team) { id issues(first: 50) { nodes { ` + fields + ` } } }
}`
const moveQuery = `mutation MoveCard($issue: String!, $change: IssueUpdateInput!) {
  issueUpdate(id: $issue, input: $change) { success issue { ` + fields + ` } }
}`

export function linearBoard(options, send = fetch) {
  const settings = config.safeParse(options)
  check(settings.success, "invalid_board_binding")
  const { apiKey, teamId, columns, writable } = settings.data
  const observed = new Map()
  const allowed = new Set(columns.map(item => item.id))
  check(allowed.size === columns.length, "duplicate_column")
  async function request(query, variables, signal) {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(8_000)])
    stop.throwIfAborted()
    try {
      const response = await send(target, {
        signal: stop, method: "POST", redirect: "error", cache: "no-store",
        headers: { Authorization: apiKey, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }),
      })
      if (!response.ok || !response.body || !/^application\/(?:graphql-response\+)?json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        await response.body?.cancel()
        throw new Error()
      }
      const body = await readJson({ headers: { "content-type": "application/json" },
        [Symbol.asyncIterator]: () => response.body[Symbol.asyncIterator]() }, 262_144)
      stop.throwIfAborted()
      if (body?.data && (body.errors === undefined || (Array.isArray(body.errors) && !body.errors.length))) return body.data
    } catch {}
    throw new Fault(502, "tracker_unavailable", "Refresh the board to check its current state.")
  }

  function project(item) {
    check(item.team.id === teamId && allowed.has(item.state.id), "out_of_scope")
    return { id: item.id, column: item.state.id, title: item.title,
      revision: fingerprint([teamId, item.id, item.state.id, item.updatedAt]) }
  }

  async function list(signal) {
    const data = await request(listQuery, { team: teamId }, signal)
    const result = team.safeParse(data.team)
    check(result.success && result.data.id === teamId, "invalid_team")
    const rows = result.data.issues.nodes
    check(rows.every(row => row.team.id === teamId), "out_of_scope")
    const cards = rows.filter(row => allowed.has(row.state.id)).map(project)
    observed.clear()
    for (const card of cards) observed.set(card.id, card)
    return { columns: structuredClone(columns), cards }
  }

  async function move(input, signal) {
    const card = observed.get(input.id)
    check(card && card.revision === input.revision && allowed.has(input.column) && card.column !== input.column, "out_of_scope")
    observed.delete(input.id)
    const data = await request(moveQuery, { issue: input.id, change: { stateId: input.column } }, signal)
    const result = issue.safeParse(data.issueUpdate?.issue)
    check(data.issueUpdate?.success === true && result.success && result.data.id === input.id &&
      result.data.state.id === input.column, "reconciliation_required")
    return project(result.data)
  }
  return { list, ...(writable && { move }) }
}
