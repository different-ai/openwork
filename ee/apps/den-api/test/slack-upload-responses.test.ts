import assert from "node:assert/strict"
import { test } from "node:test"
import type { SlackUploadFailure } from "../src/slack-uploads/contract.js"
import { slackUploadFailureResponse } from "../src/slack-uploads/responses.js"

function notShared(code: string, extra: Partial<SlackUploadFailure> = {}) {
  const response = slackUploadFailureResponse({ ok: false, stage: "complete", code, ...extra, outcome: "not_shared" }, 2)
  assert.ok([409, 429, 502].includes(response.status))
  assert.match(response.body.message, /nothing was posted to Slack/i)
  assert.doesNotMatch(response.body.message, /xoxp|http|\/Users/i)
  assert.equal(response.body.outcome, undefined)
  return response
}

const privateValues = ["xoxp-test-not-real", "https://files.slack.com/upload/private", "/Users/example/private.png"]

test("an unconfirmed upload warns about a possible post without exposing the failure or suggesting a retry", () => {
  for (const code of ["ratelimited", "missing_scope", "file_update_failed", "arbitrary_code", ...privateValues]) {
    for (const [count, noun] of [[1, "file"], [4, "files"]] as const) {
      const response = slackUploadFailureResponse({
        ok: false, stage: "complete", outcome: "unknown", code, retryAfterMs: 1200, fileName: privateValues.join(" "),
      }, count)
      assert.deepEqual(response, {
        status: 502,
        body: {
          error: "slack_api_error",
          message: `Slack did not confirm the upload. The ${noun} may already be in the channel. Check Slack before trying again.`,
          outcome: "unknown",
          retryable: false,
        },
      })
      assert.doesNotMatch(response.body.message, /nothing was posted|xoxp|http|\/Users/i)
    }
  }
})

test("rate limiting tells the person to wait and preserves Slack's retry delay", () => {
  for (const retryAfterMs of [2500, 0]) {
    const { status, body } = notShared("ratelimited", { retryAfterMs })
    assert.equal(status, 429)
    assert.equal(body.error, "slack_api_error")
    assert.equal(body.slackError, "ratelimited")
    assert.equal(body.retryAfterMs, retryAfterMs)
    assert.match(body.message, /Slack is limiting requests.*wait.*try again/i)
  }
})

test("missing permissions and credential problems point to the Slack connection", () => {
  for (const code of ["missing_scope", "invalid_auth", "not_authed", "token_revoked", "token_expired",
    "account_inactive", "not_allowed_token_type", "team_access_not_granted"]) {
    const { status, body } = notShared(code)
    assert.equal(status, 409, code)
    assert.equal(body.error, "needs_connection", code)
    assert.match(body.message, /reconnect.*Your Connections/i, code)
    if (code === "missing_scope") assert.match(body.message, /files:write permission.*ask an admin/i)
  }
})

test("destination, file, and workspace restrictions tell the person what to do next", () => {
  const cases = {
    channel_not_found: /could not find that channel.*choose another/i,
    invalid_channel: /could not find that channel.*choose another/i,
    not_in_channel: /your Slack account must be in that channel.*join/i,
    no_permission: /does not let you post.*ask a Slack admin/i,
    is_archived: /channel is archived.*choose an active channel/i,
    thread_not_found: /could not find that thread.*choose the original message/i,
    invalid_thread_ts: /could not find that thread.*choose the original message/i,
    restricted_action: /does not let you post.*ask a Slack admin/i,
    posting_to_channel_denied: /does not let you post.*ask a Slack admin/i,
    posting_to_general_channel_denied: /who can post in #general.*choose another channel/i,
    ekm_access_denied: /paused posting.*ask a Slack admin/i,
    file_not_found: /could not find the uploaded file.*select the file again/i,
    file_update_failed: /could not finish.*try uploading/i,
    invalid_arguments: /did not accept the upload details.*check the files/i,
    msg_too_long: /note.*too long.*shorten the note/i,
    file_type_not_allowed: /does not allow this type of file.*choose an allowed file type/i,
    blocked_file_type: /does not allow this type of file.*choose an allowed file type/i,
    file_upload_size_restricted: /larger than.*choose a smaller file/i,
    file_uploads_disabled: /turned off file uploads.*ask a Slack admin/i,
    file_uploads_except_images_disabled: /only allows image uploads.*choose an image/i,
    storage_limit_reached: /out of space.*free up space/i,
    slack_connect_blocked_file_type: /Slack Connect.*choose an allowed file type/i,
    slack_connect_file_upload_sharing_blocked: /turned off file uploads in Slack Connect.*choose a different channel/i,
    user_is_external_guest: /external guests.*ask a workspace member/i,
  }
  for (const [code, expected] of Object.entries(cases)) {
    const { status, body } = notShared(code)
    assert.equal(status, 502, code)
    assert.equal(body.error, "slack_api_error", code)
    assert.equal(body.slackError, code)
    assert.match(body.message, expected, code)
  }
})

test("local safety refusals explain what happened without exposing transport details", () => {
  const cases = {
    untrusted_upload_url: /address OpenWork does not trust.*did not send the file to that address.*directly in Slack/i,
    sandbox_slack_unavailable: /test workspace is unavailable.*choose a different Slack connection/i,
  }
  for (const [code, expected] of Object.entries(cases)) {
    const { status, body } = notShared(code, { stage: "prepare", fileName: privateValues.join(" ") })
    assert.equal(status, 502, code)
    assert.equal(body.error, "slack_api_error", code)
    assert.equal(body.slackError, undefined)
    assert.match(body.message, expected, code)
  }
})

test("the generic response names only safe files and only before final sharing", () => {
  for (const stage of ["prepare", "bytes", "complete"] as const) {
    const { status, body } = notShared("other_slack_error", { stage, fileName: "  cha\u0000rt\n\u202e.png " })
    assert.equal(status, 502)
    assert.equal(body.error, "slack_api_error")
    assert.match(body.message, /Slack did not accept the upload, so nothing was posted to Slack\./)
    assert.doesNotMatch(body.message, /[\p{Cc}\p{Cf}]/u)
    assert.equal(body.message.includes("chart.png"), stage !== "complete")
  }
  const longName = "a".repeat(120) + ".png"
  const { body } = notShared("other_slack_error", { stage: "bytes", fileName: longName })
  assert.match(body.message, /“a{120}”/)
  assert.ok(!body.message.includes(longName))
})

test("only short lowercase error codes can reach slackError and upstream data never enters messages", () => {
  for (const value of [...privateValues, "C:\\private\\image.png", '{"error":"UPSTREAM_BODY"}', "invalid arguments", "invalid_code\n", "NOT_VALID", "a".repeat(65), ""]) {
    const { body } = notShared(value, { stage: "prepare", fileName: value })
    assert.equal(body.slackError, undefined, JSON.stringify(value))
    assert.doesNotMatch(body.message, /UPSTREAM_BODY|private\\image/)
  }
  for (const code of ["error_42", "_".repeat(64), "constructor"]) {
    const { status, body } = notShared(code)
    assert.equal(status, 502)
    assert.equal(body.slackError, code)
    assert.ok(!body.message.includes(code))
  }
})
