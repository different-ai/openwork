import type { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { markFeaturesUsed } from "../../feature-usage.js"
import { organizationFeatureEnabled } from "../../features.js"
import { cloudTransportRoute } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import { resolveSlackUploadAccess } from "../../slack-uploads/access.js"
import { slackUploadCallerIsInteractive } from "../../slack-uploads/caller.js"
import {
  SLACK_UPLOAD_BODY_MAX_BYTES,
  SLACK_UPLOAD_FEATURE,
  SLACK_UPLOAD_MAX_BYTES,
  SLACK_UPLOAD_MAX_FILES,
  SLACK_UPLOAD_ROUTE,
  slackUploadPayloadSchema,
  slackUploadResponseSchema,
  type ResolveSlackUploadAccess,
  type SlackUploadFile,
  type UploadFilesToSlack,
} from "../../slack-uploads/contract.js"
import { slackUploadFailureResponse } from "../../slack-uploads/responses.js"
import { uploadFilesToSlack } from "../../slack-uploads/transport.js"
import type { OrgRouteVariables } from "./shared.js"

type SlackUploadRouteOptions = {
  transportRoute?: ReturnType<typeof cloudTransportRoute>
  access?: ResolveSlackUploadAccess
  upload?: UploadFilesToSlack
  featureEnabled?: (input: { organizationId: string; userId: string }) => Promise<boolean>
  markUsed?: typeof markFeaturesUsed
  interactiveCaller?: (request: Request) => Promise<boolean>
}

const MIME_TYPE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const needsConnectionSchema = z.object({ error: z.literal("needs_connection"), message: z.string() })
const policyErrorSchema = z.object({ error: z.literal("policy_blocked"), message: z.string() })
const featureDisabledSchema = z.object({ error: z.literal("feature_disabled") })
const upstreamErrorSchema = z.object({
  error: z.literal("slack_api_error"),
  message: z.string(),
  slackError: z.string().optional(),
  outcome: z.literal("unknown").optional(),
  retryable: z.literal(false).optional(),
  retryAfterMs: z.number().optional(),
})

export function registerSlackUploadRoutes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  options: SlackUploadRouteOptions = {},
) {
  const featureEnabled = options.featureEnabled ?? (({ organizationId, userId }) => organizationFeatureEnabled(organizationId, SLACK_UPLOAD_FEATURE, { userId }))
  const access = options.access ?? resolveSlackUploadAccess
  const upload = options.upload ?? uploadFilesToSlack
  const markUsed = options.markUsed ?? markFeaturesUsed
  const interactiveCaller = options.interactiveCaller ?? slackUploadCallerIsInteractive

  app.post(
    SLACK_UPLOAD_ROUTE,
    describeRoute({
      "x-mcp": false,
      operationId: "uploadHostSlackFiles",
      tags: ["Direct uploads"],
      security: [{ mcpAccessToken: [] }],
      summary: "Upload multipart workspace files directly to Slack",
      description: "Shares up to ten files as the calling member in one Slack channel message or thread reply. File bytes are not stored or returned. An uncertain result must not be retried automatically.",
      responses: {
        200: jsonResponse("Slack files uploaded and shared.", slackUploadResponseSchema),
        400: jsonResponse("The multipart upload was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("An administrator has blocked this connection or tool.", policyErrorSchema),
        404: jsonResponse("Slack file uploads are not enabled.", featureDisabledSchema),
        409: jsonResponse("The member must connect Slack or grant permission to upload files.", needsConnectionSchema),
        413: jsonResponse("The direct upload request is too large.", invalidRequestSchema),
        429: jsonResponse("Slack rate limited the upload.", upstreamErrorSchema),
        502: jsonResponse("Slack rejected the upload or the outcome is unknown.", upstreamErrorSchema),
      },
    }),
    options.transportRoute ?? cloudTransportRoute(),
    bodyLimit({
      maxSize: SLACK_UPLOAD_BODY_MAX_BYTES,
      onError: (c) => c.json({ error: "invalid_request", message: "Direct upload request is too large." }, 413),
    }),
    async (c) => {
      const organizationContext = c.get("organizationContext")
      if (!organizationContext) return c.json({ error: "unauthorized" }, 401)
      const { organization: { id: organizationId }, currentMember: { id: orgMembershipId, userId } } = organizationContext
      if (!await featureEnabled({ organizationId, userId })) return c.json({ error: "feature_disabled" }, 404)
      if (!await interactiveCaller(c.req.raw)) {
        return c.json({ error: "policy_blocked", message: "Slack file uploads need a person to approve them in the OpenWork desktop app, so nothing was uploaded." }, 403)
      }

      const invalid = (message: string) => c.json({ error: "invalid_request", message }, 400)
      if (!/^multipart\/form-data\s*(?:;|$)/i.test(c.req.header("content-type") ?? "")) {
        return invalid("Send a multipart form with file and payload parts.")
      }
      const form = await c.req.formData().catch(() => null)
      if (!form) return invalid("The multipart upload could not be read.")
      for (const key of form.keys()) {
        if (key !== "file" && key !== "payload") return invalid("Only file and payload parts are allowed.")
      }
      const fileParts = form.getAll("file")
      if (fileParts.length < 1 || fileParts.length > SLACK_UPLOAD_MAX_FILES) {
        return invalid(`Attach 1 to ${SLACK_UPLOAD_MAX_FILES} files.`)
      }
      if (!fileParts.every((file): file is File => file instanceof File && file.size > 0 && file.name.trim() !== "")) {
        return invalid("Each file part must be a named, non-empty file.")
      }
      if (fileParts.reduce((total, file) => total + file.size, 0) > SLACK_UPLOAD_MAX_BYTES) {
        return invalid("Slack uploads support up to 4 MiB of files in all.")
      }
      const [payload, ...extraPayloads] = form.getAll("payload")
      if (typeof payload !== "string" || extraPayloads.length) return invalid("Send exactly one JSON payload part.")
      let payloadJson: unknown
      try {
        payloadJson = JSON.parse(payload)
      } catch {
        return invalid("The payload must be valid JSON.")
      }
      const parsed = slackUploadPayloadSchema.safeParse(payloadJson)
      if (!parsed.success) {
        const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "payload")
        return invalid(`The Slack upload payload is invalid. Check ${[...new Set(fields)].join(", ")}.`)
      }
      const { channelId, threadTs, initialComment, connectionId } = parsed.data
      const granted = await access({ organizationId, orgMembershipId, userId, connectionId })
      if (!granted.ok) return c.json(granted.body, granted.status)

      const files = await Promise.all(fileParts.map(async (file): Promise<SlackUploadFile> => {
        const basename = file.name.split(/[/\\]/).at(-1) ?? ""
        const name = Array.from(basename.replace(/\p{Cc}/gu, " ").trim()).slice(0, 255).join("").trim() || "file"
        return {
          name,
          contentType: MIME_TYPE.test(file.type) ? file.type : "application/octet-stream",
          bytes: new Uint8Array(await file.arrayBuffer()),
        }
      }))
      const result = await upload({ token: granted.token, apiBaseUrl: granted.apiBaseUrl, channelId, threadTs, initialComment, files, signal: c.req.raw.signal })
      if (!result.ok) {
        const { body, status } = slackUploadFailureResponse(result, files.length)
        return c.json(body, status)
      }
      markUsed({ organizationId, memberId: orgMembershipId, keys: [SLACK_UPLOAD_FEATURE] })
      return c.json({ ok: true, channelId, ...(threadTs ? { threadTs } : {}), files: result.files })
    },
  )
}
