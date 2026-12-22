# Synchronous PR on push approval

- **Feature key:** `cloudCodingSyncApprove`
- **Deployments:** `cloud`
- **Default:** `false`
- **Author:** `@benjaminshafii`

## What changes

When `cloudCodingSyncApprove` is enabled for an organization:

1. **Short-lived encrypted staging:** When a Cloud coding task calls `POST /v1/cloud-coding/gateway/push-approvals`, Den keeps `cloud_coding_push_approval` metadata-only and stores the bounded, gzip-compressed `changeSet` encrypted at rest in `cloud_coding_staged_change` with the same 24-hour expiry (`CLOUD_CODING_APPROVAL_TTL_MS`).
2. **Synchronous commit and PR on `Allow once`:** When the approving member clicks **Allow once** on Den web, Workbot, Slack, or via `openwork approvals allow <approval-id>`, Den decrypts the staged `changeSet`, verifies its `treeSha` matches the exact approved commit, pushes to GitHub using the member's linked GitHub token, opens the pull request synchronously, and immediately deletes the staged row.
3. **Immediate cleanup:** Staged change sets are deleted immediately when pushed, denied, superseded by a newer approval on the same task, or expired.
4. **No VM wakeup required:** Scheduled agent routines and Listeners can exit immediately after requesting push approval (`--wait-seconds 0`), and approvals decided hours later still open the pull request in ~1 second.

## For whom

Members in organizations with `cloudCoding` (and optionally `agentCloudCoding`) enabled who approve Cloud coding pushes asynchronously across Web, Desktop, Slack, or the CLI.

## How to try it

1. Turn on `cloudCodingSyncApprove` for a test organization in `/admin` (or with `den_set_org_capability`).
2. Run a Cloud coding task (from chat or a scheduled personal agent) that calls `openwork-code.mjs request-push --wait-seconds 0`.
3. Approve the pending push via Den web, Slack, or `openwork approvals allow <approval-id>`.
4. Verify the response returns `status: "pushed"` with `headSha` and `pullRequest.url`, and that `cloud_coding_staged_change` has no remaining row for that approval.

## What turning it off does

Turning `cloudCodingSyncApprove` off (or tripping its kill switch) immediately stops staging new encrypted change sets and reverts `POST .../decision` to setting `status = "approved"` so live polling helpers or Slack continuation push instead. Existing pull requests, approval history, and pending approvals remain readable, and any previously staged blobs expire and are cleaned up automatically.

## What to watch

- Structured logs: `cloud_coding_sync_approve_failed` (transient GitHub push/PR failure during synchronous approval; the approval remains `approved` so a live helper or retry can complete it).
- Audit events: `cloud_coding.push.approved`, `cloud_coding.push.completed`, and `cloud_coding.pull_request.opened` continue to be recorded under the approving member.
