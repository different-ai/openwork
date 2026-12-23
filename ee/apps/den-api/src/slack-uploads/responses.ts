import type { SlackUploadFailure, SlackUploadFailureResponse } from "./contract.js"

const reconnect = "Slack could not verify your connection. Reconnect Slack in Your Connections, then try again."
const connectionMessages: Readonly<Record<string, string>> = {
  missing_scope: "Your Slack connection needs the files:write permission. Ask an admin to add it, then reconnect Slack in Your Connections and try again.",
  invalid_auth: reconnect,
  not_authed: reconnect,
  token_revoked: reconnect,
  token_expired: reconnect,
  account_inactive: reconnect,
  not_allowed_token_type: reconnect,
  team_access_not_granted: "Your Slack connection does not have access to that workspace. Reconnect the right Slack account in Your Connections, then try again.",
}

const channelNotFound = "Slack could not find that channel. Check the channel in Slack or choose another one."
const joinChannel = "Your Slack account must be in that channel to upload files there. Join the channel or ask for an invite, then try again."
const threadNotFound = "Slack could not find that thread. Choose the original message in the channel and try again."
const postingRestricted = "Slack does not let you post in that channel. Choose another channel or ask a Slack admin for help."
const fileTypeBlocked = "Your Slack workspace does not allow this type of file. Choose an allowed file type or ask a Slack admin for help."
const slackMessages: Readonly<Record<string, string>> = {
  channel_not_found: channelNotFound,
  invalid_channel: channelNotFound,
  not_in_channel: joinChannel,
  no_permission: postingRestricted,
  is_archived: "That Slack channel is archived. Choose an active channel and try again.",
  thread_not_found: threadNotFound,
  invalid_thread_ts: threadNotFound,
  restricted_action: postingRestricted,
  posting_to_channel_denied: postingRestricted,
  posting_to_general_channel_denied: "Your Slack workspace restricts who can post in #general. Choose another channel or ask a Slack admin for help.",
  ekm_access_denied: "Your Slack admins have paused posting. Ask a Slack admin when you can try again.",
  file_not_found: "Slack could not find the uploaded file. Select the file again and retry the upload.",
  file_update_failed: "Slack could not finish the upload. Try uploading the file again.",
  invalid_arguments: "Slack did not accept the upload details. Check the files, channel, and thread, then try again.",
  msg_too_long: "The note for this upload is too long for Slack. Shorten the note and try again.",
  file_type_not_allowed: fileTypeBlocked,
  blocked_file_type: fileTypeBlocked,
  file_upload_size_restricted: "The file is larger than your Slack workspace allows. Choose a smaller file and try again.",
  file_uploads_disabled: "Your Slack workspace has turned off file uploads. Ask a Slack admin for help.",
  file_uploads_except_images_disabled: "Your Slack workspace only allows image uploads. Choose an image or ask a Slack admin for help.",
  storage_limit_reached: "Your Slack workspace is out of space for uploads. Ask a Slack admin to free up space before trying again.",
  slack_connect_blocked_file_type: "Slack Connect does not allow this file type. Choose an allowed file type or ask a Slack admin for help.",
  slack_connect_file_upload_sharing_blocked: "Your workspace has turned off file uploads in Slack Connect. Choose a different channel or ask a Slack admin for help.",
  user_is_external_guest: "Slack does not allow external guests to upload files. Ask a workspace member to share the file.",
  untrusted_upload_url: "Slack returned an upload address OpenWork does not trust. OpenWork did not send the file to that address. Upload the file directly in Slack instead.",
  sandbox_slack_unavailable: "The Slack test workspace is unavailable. Try again after the test workspace is back, or choose a different Slack connection.",
}

const transportCodes = new Set([
  "aborted", "http_error", "invalid_request", "invalid_response", "network_error",
  "sandbox_slack_unavailable", "timeout", "untrusted_upload_url",
])

function safeFileName(name: string | undefined): string {
  const clean = name?.replace(/[\p{Cc}\p{Cf}]/gu, "").trim() ?? ""
  if (/[\\/:]|http|xox[a-z]|xapp/i.test(clean)) return ""
  return Array.from(clean).slice(0, 120).join("")
}

export function slackUploadFailureResponse(failure: SlackUploadFailure, fileCount: number): SlackUploadFailureResponse {
  if (failure.outcome === "unknown") {
    return {
      status: 502,
      body: {
        error: "slack_api_error",
        message: `Slack did not confirm the upload. The ${fileCount === 1 ? "file" : "files"} may already be in the channel. Check Slack before trying again.`,
        outcome: "unknown",
        retryable: false,
      },
    }
  }

  const { code } = failure
  const nothingPosted = "Nothing was posted to Slack."
  if (Object.hasOwn(connectionMessages, code)) {
    return { status: 409, body: { error: "needs_connection", message: `${nothingPosted} ${connectionMessages[code]}` } }
  }
  if (code === "ratelimited") {
    return {
      status: 429,
      body: {
        error: "slack_api_error",
        slackError: code,
        retryAfterMs: failure.retryAfterMs ?? 30_000,
        message: `Slack is limiting requests right now. ${nothingPosted} Wait a little, then try again.`,
      },
    }
  }

  const fileName = failure.stage === "complete" ? "" : safeFileName(failure.fileName)
  const details = Object.hasOwn(slackMessages, code) ? slackMessages[code] : ""
  const explanation = details
    ? `${nothingPosted} ${details}`
    : "Slack did not accept the upload, so nothing was posted to Slack. Check the files and destination, then try again."
  const message = fileName ? `${explanation} File: “${fileName}”.` : explanation
  const slackError = /^[a-z0-9_]{1,64}$/.test(code) && !transportCodes.has(code) ? code : undefined
  return { status: 502, body: { error: "slack_api_error", message, ...(slackError ? { slackError } : {}) } }
}
