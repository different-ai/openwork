import type { Env, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { attributeAuditRequest, auditServiceAttribution } from "../audit/request-capture.js"
import { signedWebhookRoute } from "../middleware/index.js"
import { jsonResponse, okSchema, textResponse } from "../openapi.js"
import type { TeamsConfig } from "./config.js"
import type { TeamsActor } from "./identity.js"
import { parseTeamsActivity, type TeamsTurn } from "./protocol.js"

export type TeamsRouteDeps = {
  config: TeamsConfig | null
  verify: (authorization: string | undefined, serviceUrl: string, appId: string) => Promise<boolean>
  resolve: (config: TeamsConfig, turn: TeamsTurn) => Promise<TeamsActor | null>
  enqueue: (turn: TeamsTurn) => Promise<boolean>
  control: (turn: TeamsTurn, actor: TeamsActor) => Promise<void>
}

const rejectedSchema = z.object({ ok: z.literal(false) })

export function registerTeamsAssistantRoutes<T extends Env>(app: Hono<T>, deps: TeamsRouteDeps) {
  app.post(
    "/v1/teams/messages",
    describeRoute({
      "x-mcp": false,
      tags: ["Webhooks"],
      summary: "Receive Microsoft Teams bot activities",
      description: "Verifies Bot Framework requests and accepts direct messages, mentions and card actions from authorized members of the configured Teams tenant.",
      security: [],
      responses: {
        200: jsonResponse("Activity acknowledged.", okSchema),
        400: jsonResponse("Invalid Teams activity envelope.", rejectedSchema),
        401: jsonResponse("Missing or invalid Bot Framework authorization.", rejectedSchema),
        404: jsonResponse("Teams assistant is not configured.", rejectedSchema),
        413: textResponse("Teams activity exceeds the request size limit."),
        503: jsonResponse("Teams activity could not be enqueued.", rejectedSchema),
      },
    }),
    signedWebhookRoute,
    bodyLimit({ maxSize: 1_000_000 }),
    async (c) => {
      const { config } = deps
      if (!config) return c.json({ ok: false }, 404)
      const authorization = c.req.header("authorization")
      if (!authorization) return c.json({ ok: false }, 401)

      let raw: unknown
      try {
        raw = await c.req.json<unknown>()
      } catch {
        return c.json({ ok: false }, 400)
      }
      if (!raw || typeof raw !== "object" || !("serviceUrl" in raw) || typeof raw.serviceUrl !== "string" || !raw.serviceUrl)
        return c.json({ ok: false }, 400)
      if (!(await deps.verify(authorization, raw.serviceUrl, config.appId))) return c.json({ ok: false }, 401)

      const turn = parseTeamsActivity(raw, config)
      if (!turn) return c.json({ ok: true })
      const actor = await deps.resolve(config, turn)
      if (!actor) return c.json({ ok: true })

      const audited = await attributeAuditRequest(c, {
        organizationId: actor.organizationId, origin: "webhook",
        ...auditServiceAttribution("teams_installation", config.appId, { memberId: actor.memberId }),
      })
      if (!audited.ok) return audited.response
      try {
        if (turn.action) await deps.control(turn, actor)
        else await deps.enqueue({ ...turn, boundMemberId: actor.memberId })
      } catch {
        return c.json({ ok: false }, 503)
      }
      return c.json({ ok: true })
    },
  )
}
