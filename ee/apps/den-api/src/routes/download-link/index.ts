import { createHash } from "node:crypto"
import type { Env, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { OPENWORK_DOWNLOAD_URL } from "../../CONSTS.js"
import { deploymentFeatureEnabled } from "../../features.js"
import { jsonValidator, publicRoute } from "../../middleware/index.js"
import { jsonResponse } from "../../openapi.js"
import { requestClientIpKey } from "../../request-client-ip.js"
import { DenEmailSendError, sendEmail } from "../../utils/email/send-email.js"
import { checkRateLimit } from "../../utils/rate-limit.js"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const PER_EMAIL_MAX = 3
const PER_ADDRESS_MAX = 30
const DEPLOYMENT_MAX = 300

const campaignValue = z.string().trim().min(1).max(120).regex(/^[\w.~ +-]+$/)

const campaignSchema = z.object({
  utm_source: campaignValue.optional(),
  utm_medium: campaignValue.optional(),
  utm_campaign: campaignValue.optional(),
  utm_content: campaignValue.optional(),
  utm_term: campaignValue.optional(),
}).strict()

const downloadLinkRequestSchema = z.object({
  email: z.string().trim().max(254).email().transform((email) => email.toLowerCase()),
  campaign: campaignSchema.optional().meta({ description: "The campaign that brought the person to the website. It is added to the emailed link so the download is counted for that campaign." }),
}).strict().meta({ ref: "DownloadLinkRequest" })

const downloadLinkResponseSchema = z.object({ ok: z.literal(true) }).meta({ ref: "DownloadLinkResponse" })
const downloadLinkRateLimitedSchema = z.object({ error: z.literal("rate_limited"), message: z.string() }).meta({ ref: "DownloadLinkRateLimitedError" })
const downloadLinkEmailFailedSchema = z.object({ error: z.literal("download_link_email_failed"), message: z.string() }).meta({ ref: "DownloadLinkEmailFailedError" })

type Campaign = z.infer<typeof campaignSchema>

const EMAIL_CAMPAIGN: Campaign = { utm_source: "openwork", utm_medium: "email", utm_campaign: "download-link" }

function sha256Hex(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

export function downloadLinkUrl(campaign: Campaign | undefined) {
  const url = new URL(OPENWORK_DOWNLOAD_URL)
  const cameWithCampaign = campaign !== undefined && Boolean(campaign.utm_source ?? campaign.utm_campaign)
  for (const [key, value] of Object.entries(cameWithCampaign ? campaign : EMAIL_CAMPAIGN)) {
    if (value) url.searchParams.set(key, value)
  }
  url.searchParams.set("ref", "emailed-link")
  return url.toString()
}

export function registerDownloadLinkRoutes<T extends Env>(app: Hono<T>) {
  app.post(
    "/v1/download-link",
    describeRoute({
      "x-mcp": false,
      tags: ["System"],
      security: [],
      summary: "Email someone the OpenWork desktop download link",
      description: "Sends the desktop download link to an email address typed on the website, for people who are on a phone and will install at a computer. The email always has the same content. Each address, each caller and the deployment as a whole are limited.",
      responses: {
        200: jsonResponse("Download link email sent.", downloadLinkResponseSchema),
        400: jsonResponse("The email address or campaign was invalid.", z.object({ error: z.literal("invalid_request") })),
        404: jsonResponse("Emailed download links are not turned on for this deployment.", z.object({ error: z.literal("not_found") })),
        429: jsonResponse("Too many download link emails were requested.", downloadLinkRateLimitedSchema),
        502: jsonResponse("The email could not be sent.", downloadLinkEmailFailedSchema),
      },
    }),
    publicRoute,
    jsonValidator(downloadLinkRequestSchema),
    async (c) => {
      if (!(await deploymentFeatureEnabled("landingDownloadLinkEmail"))) {
        return c.json({ error: "not_found" as const }, 404)
      }

      const { email, campaign } = c.req.valid("json")
      const now = Date.now()
      const limits: Array<[string, number, number]> = [
        [`download-link:address:${sha256Hex(requestClientIpKey(c.req.raw.headers))}`, PER_ADDRESS_MAX, HOUR_MS],
        [`download-link:email:${sha256Hex(email)}`, PER_EMAIL_MAX, DAY_MS],
        ["download-link:deployment", DEPLOYMENT_MAX, HOUR_MS],
      ]
      for (const [key, max, windowMs] of limits) {
        const retryAfter = await checkRateLimit(key, max, windowMs, now)
        if (retryAfter !== null) {
          c.header("Retry-After", String(retryAfter))
          return c.json({ error: "rate_limited" as const, message: "Too many download link emails. Try again later." }, 429)
        }
      }

      try {
        await sendEmail({ to: email, template: "downloadLink", props: { downloadUrl: downloadLinkUrl(campaign) } })
      } catch (error) {
        if (error instanceof DenEmailSendError) {
          return c.json({ error: "download_link_email_failed" as const, message: "The download link could not be emailed. Try again later." }, 502)
        }
        throw error
      }

      return c.json({ ok: true as const })
    },
  )
}
