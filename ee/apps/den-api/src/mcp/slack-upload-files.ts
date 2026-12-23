import { z } from "zod"
import { SLACK_UPLOAD_CAPABILITY, SLACK_UPLOAD_HOST_TOOL, SLACK_UPLOAD_MAX_FILES, slackUploadPayloadSchema } from "../slack-uploads/contract.js"
import { scoreText, singular, tokenize, type CapabilityMatch } from "./search.js"

export const SLACK_UPLOAD_FILES_SUMMARY =
  `Upload files from this computer to a Slack channel or thread as you: in the OpenWork desktop app, use ${SLACK_UPLOAD_HOST_TOOL} with channelId, optional threadTs, optional initialComment, and 1 to ${SLACK_UPLOAD_MAX_FILES} local paths; the person approves the upload in chat. This catalog entry cannot receive file bytes itself; never paste file contents or URLs into slack_send_message as a substitute.`

const { $schema: _draft, ...argumentsSchema } = z.toJSONSchema(slackUploadPayloadSchema.extend({
  paths: z.array(z.string().min(1)).min(1).max(SLACK_UPLOAD_MAX_FILES)
    .describe("Workspace-relative paths or absolute paths under an authorized workspace root; no URLs."),
}).strict(), { io: "input" })

const STANDALONE_UPLOAD_WORDS = new Set(["upload", "uploading", "attachment"])
const SHARE_WORDS = new Set(["attach", "attaching", "share", "sharing", "send", "post"])
const FILE_WORDS = new Set(["file", "image", "screenshot", "png", "pdf", "photo", "picture", "document", "jpeg", "jpg", "gif"])
const SEARCH_NAME_TOKENS = [...tokenize(SLACK_UPLOAD_CAPABILITY), ...STANDALONE_UPLOAD_WORDS, ...SHARE_WORDS, ...FILE_WORDS]

export function isSlackUploadFilesCapabilityName(name: string): boolean {
  return name === SLACK_UPLOAD_CAPABILITY
}

export function searchSlackUploadFilesCapability(query: string, options: { enabled?: boolean } = {}): CapabilityMatch[] {
  if (options.enabled === false) return []
  const queryTokens = tokenize(query)
  const exact = isSlackUploadFilesCapabilityName(query.trim().toLowerCase())
  const terms = queryTokens.map(singular)
  if (!exact && !(terms.includes("slack") && (terms.some((term) => STANDALONE_UPLOAD_WORDS.has(term))
    || (terms.some((term) => SHARE_WORDS.has(term)) && terms.some((term) => FILE_WORDS.has(term)))))) return []
  const score = scoreText(SEARCH_NAME_TOKENS, tokenize(SLACK_UPLOAD_FILES_SUMMARY), queryTokens)
    + (exact ? queryTokens.length * (6 + 2 + 1) + 1 : 0)
  return [{
    name: SLACK_UPLOAD_CAPABILITY,
    method: "SLACK",
    path: SLACK_UPLOAD_CAPABILITY,
    score,
    summary: SLACK_UPLOAD_FILES_SUMMARY,
    pathParams: [],
    queryParams: [],
    hasBody: true,
    argumentsSchema,
    invocation: { argumentsField: "body" },
    readOnly: false,
    kind: "slack_upload_files",
    hint: `Use ${SLACK_UPLOAD_HOST_TOOL} in the OpenWork desktop app, not execute_capability.`,
  }]
}

export const slackUploadFilesPreflight = {
  ok: false,
  error: "file_input_requires_host",
  uploaded: false,
  message: `Uploading local files to Slack requires the OpenWork desktop app. Nothing was uploaded. In the desktop app, use the ${SLACK_UPLOAD_HOST_TOOL} tool instead; do not send the file another way.`,
} as const

export const slackUploadFilesPreflightSchema = z.object({
  ok: z.literal(slackUploadFilesPreflight.ok),
  error: z.literal(slackUploadFilesPreflight.error),
  uploaded: z.literal(slackUploadFilesPreflight.uploaded),
  message: z.literal(slackUploadFilesPreflight.message),
}).strict()
