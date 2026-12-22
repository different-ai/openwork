import { api } from "../api.ts"
import { dryRun, noArgs, oneArg, openSession, withRecentSignIn, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, isRecord, items, optionalText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { mineOrAnyAgent } from "./agents.ts"

const ROOT = "/v1/cloud-coding/approvals"

type PushApprovalFile = { path: string; change: string }
type PushApprovalPullRequest = { number: number; url: string; state: string }
type PushApproval = {
  id: string
  taskId: string
  agentId: string | null
  agentName: string | null
  status: string
  repositoryFullName: string
  branch: string
  baseBranch: string
  headSha: string | null
  title: string
  fileCount: number
  files: PushApprovalFile[]
  tests: { status: string; command: string | null; summary: string | null }
  requestedAt: string
  expiresAt: string
  decidedAt: string | null
  pullRequest: PushApprovalPullRequest | null
}

function parseApproval(raw: unknown): PushApproval {
  const id = text(raw, "id")
  if (!id) throw new CliError("unexpected_response", "The server returned a push approval without an id.")
  const rawPr = field(raw, "pullRequest")
  const prNumber = isRecord(rawPr) ? Number(field(rawPr, "number")) : NaN
  const prUrl = isRecord(rawPr) ? optionalText(rawPr, "url") : null
  const prState = isRecord(rawPr) ? optionalText(rawPr, "state") : null
  const rawTests = field(raw, "tests")
  return {
    id,
    taskId: text(raw, "taskId"),
    agentId: optionalText(raw, "agentId"),
    agentName: optionalText(raw, "agentName"),
    status: text(raw, "status"),
    repositoryFullName: text(raw, "repositoryFullName"),
    branch: text(raw, "branch"),
    baseBranch: text(raw, "baseBranch"),
    headSha: optionalText(raw, "headSha"),
    title: text(raw, "title"),
    fileCount: Number(field(raw, "fileCount") ?? 0),
    files: items(raw, "files").map((entry) => ({
      path: text(entry, "path"),
      change: text(entry, "change"),
    })),
    tests: {
      status: isRecord(rawTests) ? optionalText(rawTests, "status") ?? "not_run" : "not_run",
      command: isRecord(rawTests) ? optionalText(rawTests, "command") : null,
      summary: isRecord(rawTests) ? optionalText(rawTests, "summary") : null,
    },
    requestedAt: text(raw, "requestedAt"),
    expiresAt: text(raw, "expiresAt"),
    decidedAt: optionalText(raw, "decidedAt"),
    pullRequest: Number.isFinite(prNumber) && prUrl && prState ? { number: prNumber, url: prUrl, state: prState } : null,
  }
}

function agentLabel(approval: PushApproval): string {
  return approval.agentName ?? approval.agentId ?? "—"
}

function pullRequestLabel(approval: PushApproval): string {
  return approval.pullRequest ? `#${approval.pullRequest.number} (${approval.pullRequest.state})` : "—"
}

/** List your Cloud coding push approvals, optionally narrowed to pending or one agent. */
export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const params = new URLSearchParams()
  if (context.flags.pending) params.set("status", "pending")
  if (context.flags.agent) {
    const agent = await mineOrAnyAgent(context, session, context.flags.agent)
    params.set("agentId", agent.id)
  }
  const query = params.toString()
  const path = query ? `${ROOT}?${query}` : ROOT
  const approvals = items(await api(context.io, session, "GET", path), "approvals").map(parseApproval)
  emit(
    context.io,
    context.json,
    { approvals },
    approvals.length
      ? table(
        ["ID", "STATUS", "AGENT", "REPOSITORY", "BRANCH", "FILES", "PULL REQUEST"],
        approvals.map((approval) => [
          approval.id,
          approval.status,
          agentLabel(approval),
          approval.repositoryFullName,
          approval.branch,
          String(approval.fileCount),
          pullRequestLabel(approval),
        ]),
      )
      : context.flags.pending ? "No pending Cloud coding push approvals." : "No Cloud coding push approvals found.",
  )
}

/** Inspect one Cloud coding push approval, its changed files, test report, and PR link. */
export async function get(context: Context): Promise<void> {
  const id = oneArg(context, "approval id")
  const session = await openSession(context)
  const approval = parseApproval(await api(context.io, session, "GET", `${ROOT}/${encodeURIComponent(id)}`))
  const lines = [
    `${approval.title} (${approval.id})`,
    `Status: ${approval.status}`,
    `Repository: ${approval.repositoryFullName} (${approval.baseBranch} <- ${approval.branch})`,
    `Agent: ${agentLabel(approval)}`,
    `Tests: ${approval.tests.status}${approval.tests.summary ? ` — ${approval.tests.summary}` : ""}`,
    ...(approval.pullRequest ? [`Pull request: ${approval.pullRequest.url} (#${approval.pullRequest.number}, ${approval.pullRequest.state})`] : []),
    ...(approval.files.length ? ["", "Files:", ...approval.files.map((file) => `  ${file.change.padEnd(8)} ${file.path}`)] : []),
  ]
  emit(context.io, context.json, approval, lines.join("\n"))
}

async function decide(context: Context, decision: "allow_once" | "deny"): Promise<void> {
  const id = oneArg(context, "approval id")
  const session = await openSession(context)
  const path = `${ROOT}/${encodeURIComponent(id)}/decision`
  const body = { decision }
  if (dryRun(context, "POST", path, body)) return
  const approval = parseApproval(await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, body)))
  const message = decision === "deny"
    ? `Denied push approval ${approval.id}. Nothing was pushed.`
    : approval.pullRequest
      ? `Approved ${approval.id} and opened pull request #${approval.pullRequest.number}: ${approval.pullRequest.url}`
      : `Approved ${approval.id} for ${approval.repositoryFullName} (${approval.branch}). Waiting for the push to complete.`
  emit(context.io, context.json, approval, message)
}

/** Allow once on a pending Cloud coding push approval. Opens the PR immediately when synchronous approve is enabled. */
export async function allow(context: Context): Promise<void> {
  await decide(context, "allow_once")
}

/** Deny a pending Cloud coding push approval. */
export async function deny(context: Context): Promise<void> {
  await decide(context, "deny")
}
