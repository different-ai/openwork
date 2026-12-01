import assert from "node:assert/strict"

export const linearFixtureKey = "fixture-linear-key"
export const linearFixtureTeam = { id: "fixture-team", key: "DEMO", name: "Demo team" }

export function fakeLinear({ loseIssueResponse = false, loseCommentResponse = false } = {}) {
  const issues = new Map<string, { id: string; identifier: string; url: string }>()
  const issueInputs: Record<string, unknown>[] = []
  const commentInputs: Record<string, unknown>[] = []
  const comments = new Set<string>()
  const labels = new Map([["theme: Browser", "fixture-workspace-label"]])
  const labelInputs: Record<string, unknown>[] = []
  const lookups: string[] = []
  const missing = (field: string) => Response.json({ data: null, errors: [{
    message: `Entity not found: ${field === "issue" ? "Issue" : "Comment"}`, path: [field],
    extensions: { type: "invalid input", code: "INPUT_ERROR", userPresentableMessage: `Could not find referenced ${field === "issue" ? "Issue" : "Comment"}.` },
  }] })
  const fetch: typeof globalThis.fetch = async (_url, options) => {
    assert.equal(new Headers(options?.headers).get("authorization"), linearFixtureKey)
    const { query, variables } = JSON.parse(String(options?.body))
    const reply = (data: unknown) => Response.json({ data })
    if (query.includes("teams(")) return reply({ teams: { nodes: [linearFixtureTeam] } })
    if (query.includes("issue(id:")) {
      lookups.push(variables.id)
      const issue = issues.get(variables.id)
      return issue ? reply({ issue }) : missing("issue")
    }
    if (query.includes("issueLabels(")) {
      const name = variables.filter.name.eqIgnoreCase
      const id = labels.get(name)
      return reply({ issueLabels: { nodes: id ? [{ id, team: name === "theme: Browser" ? null : { id: linearFixtureTeam.id } }] : [{ id: "fixture-foreign-label", team: { id: "fixture-other-team" } }] } })
    }
    if (query.includes("issueLabelCreate(")) {
      assert.equal(variables.input.teamId, linearFixtureTeam.id)
      labelInputs.push(variables.input)
      const id = `fixture-label-${labels.size}`
      labels.set(variables.input.name, id)
      return reply({ issueLabelCreate: { success: true, issueLabel: { id } } })
    }
    if (query.includes("issueCreate(")) {
      const { id } = variables.input
      assert.match(id, /^[0-9a-f]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
      assert.equal(variables.input.teamId, linearFixtureTeam.id)
      assert.ok(!issues.has(id))
      issueInputs.push(variables.input)
      const identifier = `DEMO-${issues.size + 1}`
      const issue = { id, identifier, url: `https://linear.example.invalid/issue/${identifier}` }
      issues.set(id, issue)
      if (loseIssueResponse) { loseIssueResponse = false; throw new TypeError("Fixture connection lost after creation") }
      return reply({ issueCreate: { success: true, issue } })
    }
    if (query.includes("comment(id:")) return comments.has(variables.id) ? reply({ comment: { id: variables.id } }) : missing("comment")
    if (query.includes("commentCreate(")) {
      const { id, issueId } = variables.input
      assert.ok(issues.has(issueId))
      assert.ok(!comments.has(id))
      commentInputs.push(variables.input)
      comments.add(id)
      if (loseCommentResponse) { loseCommentResponse = false; throw new TypeError("Fixture connection lost after adding a comment") }
      return reply({ commentCreate: { success: true } })
    }
    return assert.fail("Unexpected Linear operation")
  }
  return { fetch, issueInputs, commentInputs, labels, labelInputs, lookups }
}
