# Slack file uploads

- Feature: `slackFileUploads`
- Cloud: generally available; no feature setup required
- Self-hosted: off by default; opt in with `slackFileUploads`
- Author: `benjaminshafii`

## What changes

Members with a connected Slack account can ask an agent in the desktop app to
upload 1 to 10 local files, such as four PNG charts, to a Slack channel or an
existing thread. The files are posted as the member, not as the OpenWork bot.
The Slack connector's own tools post text and read files, and an agent cannot
hand them a local file: the model never holds the bytes. Before this, an agent
could not attach files through that connection.

| What | Where |
|---|---|
| Upload local files | Desktop tool `openwork_slack_upload` |
| Receive and forward the files to Slack | Den route `POST /v1/direct-uploads/slack/files` |
| Find the upload tool | Catalog entry `slack_upload_files`, for discovery only; it directs agents to the desktop tool |

How an upload works:

1. The agent calls the tool with local file paths, an explicit Slack channel ID
   and, for a thread reply, the parent message timestamp (`threadTs`).
2. Every upload goes through the shared file-send approver and asks in the
   chat every time: people in the conversation see the files right away, so the
   card offers Allow once only, never "for this chat" or "Always". The card
   shows the file names, the channel ID, the thread timestamp for a reply and
   the start of the comment. Administrators can still set **Allow** or
   **Block** under **Send files to connected accounts**. If approval is
   declined, blocked or cannot be requested, nothing is read or sent.
3. Once approved, the desktop reads the files from authorized workspace roots
   and sends them to Den as multipart, outside model context. The desktop
   action refuses any call that did not come from that approved chat request.
4. Den uses the member's Slack connector credential to call
   `files.getUploadURLExternal` for each file, in order. It posts the exact
   bytes to each returned upload URL. In production only `https://files.slack.com`
   is trusted for those uploads. The byte requests carry no credentials and do not follow redirects.
5. Once Slack accepts every file's bytes, Den calls `files.completeUploadExternal`
   once with all file IDs, the channel ID, and the thread timestamp and initial
   comment if supplied. Slack shares all files together in one message.

If any file fails to upload, Den does not call completion and nothing is shared.
A definite Slack refusal at completion also shares nothing. If Slack does not
confirm completion (a network error, a timeout, an unexpected status, or one of
Slack's errors that can follow a partial success), the agent is told the files
may already be there and must not retry. There are no automatic retries, and
Slack rate limits are reported.

Limits: 1 to 10 non-empty files, up to 4 MiB total. The tool only reads local
files and never fetches URLs. Den does not store the files.

## Permissions and setup

Uploads need the Slack user scope `files:write`, an optional scope for the Slack
connector. An admin must add it to the organization's Slack app and connection
scopes, then each member must reconnect Slack to grant it. Without it, the
upload reports that the Slack connection does not allow file uploads yet.
The member's Slack account must be in the target channel.

Den checks every request itself, whatever client sent it:

- the caller's OpenWork token has write scope and belongs to an active member;
- the caller is a person's session: scheduled runs, Automations and agent runs
  are refused, because nobody is there to approve;
- the member has been granted the Slack connection, and it is a per-member
  OAuth connection (never a shared login or the OpenWork bot);
- an admin has not disabled the connector's tools, its `slack_send_message`
  tool, or `slack_upload_files`; a tool rule of Block or Ask on either also
  refuses the upload, since Den cannot see the desktop approval;
- **Send files to connected accounts** is not set to Block;
- the member's stored Slack grant includes `files:write`.

Den uses the stored Slack token as it is. If that token has expired the member
is asked to reconnect; refreshing it for this route is not built yet. Slack
apps made by guided setup do not rotate tokens.

## How to try it

1. On self-hosted Den only, turn `slackFileUploads` on in `/admin` › Features.
2. Make sure the Slack connection requests `files:write`, then reconnect Slack to grant it.
3. In the desktop app (OpenCode v2), ask: "Upload chart-1.png to #channel in Slack."
   Use a test channel you belong to. Approve the prompt, then check the post in Slack.

## Blocking uploads

On Cloud, administrators can block **Send files to connected accounts** or block
`slack_upload_files` in the Slack connection's tool rules. GA does not bypass
these controls or the member's upload approval.

On self-hosted Den, turning the feature off also removes the catalog entry and
makes the Den route answer 404 `feature_disabled`. The desktop tool stays listed
but reports that uploads are unavailable. Files already posted stay in Slack.

## What to watch

- `slack_api_error` responses from the Den route, especially `outcome: "unknown"`.
- A spike in `needs_connection` after rollout, which can indicate a missing scope.
- Slack rate limits on `files.*` methods, which are applied per workspace.
- Reports of duplicate posts, especially after an unconfirmed completion.
- Upload volume per member. There is no per-member upload limit yet beyond
  Slack's own rate limits.

## Verification

- `ee/apps/den-api/test/api/slack-file-uploads.api.test.ts`: the Cloud route works without rollout setup and still requires a Slack connection.
- `ee/apps/den-api/test/api/slack-features-self-hosted.api.test.ts`: self-hosted defaults and opt-in behavior.
- `ee/apps/den-api/test/slack-upload-transport.test.ts`: exact bytes, upload order and one completion for all files.
- `ee/apps/den-api/test/slack-upload-transport-failures.test.ts`: rejected upload URLs, failed transfers and completion outcomes without retries.
- `ee/apps/den-api/test/slack-upload-route.test.ts`: multipart validation, feature gating and channel or thread sharing.
- `ee/apps/den-api/test/slack-upload-access.test.ts`: member connection and scope checks, and admin tool blocks.
- `ee/apps/den-api/test/slack-upload-responses.test.ts`: safe error messages, rate limits and unknown outcomes.
- `ee/apps/den-api/test/slack-upload-capability.test.ts`: flag-gated discovery and directions to the desktop tool.
- `ee/apps/den-api/test/slack-upload-end-to-end.test.ts`: the upload path from local files through Den to mocked Slack.
- `apps/server/test/slack-upload-action.test.ts`: authorized workspace file checks and multipart forwarding.
- `apps/server/test/slack-upload-approval.test.ts`: chat approval and no file reads or sends on refusal.

All Slack calls in tests are mocked. No real Slack workspace was used. A live
upload with a real Slack app that has `files:write` has not been run yet, so
two things are still unproven: that Slack accepts the connector's member token
on these two Web API methods, and that Slack shows the files as one message.
The approval card has unit tests but no screenshot from the running app.

Not included: files over 4 MiB, uploads as the OpenWork bot, remote or cloud
sessions without the desktop host and its local files, alt text, and editing
or deleting uploaded files.
