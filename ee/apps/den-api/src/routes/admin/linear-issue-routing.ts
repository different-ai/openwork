import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { env } from "../../env.js"
import { createLinearRoutingClient } from "../../linear-client.js"
import { linearRoutingConfigured, setLinearRoutingTeam, type LinearIssuePipeline } from "../../linear-issue-routing.js"
import { adminRoute } from "../../middleware/index.js"
import { forbiddenSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import type { AuthContextVariables } from "../../session.js"

const teamSchema = z.object({ id: z.string(), key: z.string(), name: z.string() })
export const linearRoutingSettingsSchema = z.object({ linearConfigured: z.boolean(), linearTeam: teamSchema.nullable() })
const teamsSchema = z.object({ linearConfigured: z.boolean(), teams: z.array(teamSchema) })
const teamBody = z.strictObject({ teamId: z.string().trim().min(1).max(64).nullable() })
const errorSchema = (...codes: [string, ...string[]]) => z.object({ error: z.enum(codes), message: z.string() })
const routeErrors = {
  401: jsonResponse("The caller must be authenticated.", unauthorizedSchema),
  403: jsonResponse("The authenticated user is not an admin.", forbiddenSchema),
}
const noStore: MiddlewareHandler = async (c, next) => { c.header("cache-control", "no-store"); await next() }

export function registerLinearIssueRoutingRoutes<T extends { Variables: AuthContextVariables }>(
  app: Hono<T>, root: string, pipeline: LinearIssuePipeline, linearFetch?: typeof fetch,
) {
  app.get(`${root}/linear/teams`, describeRoute({
    tags: ["Admin"],
    summary: "List Linear teams for bug routing",
    description: "Returns the teams accessible to the Linear API key. When the key is not configured, returns an empty list.",
    responses: {
      200: jsonResponse("Linear team choices returned.", teamsSchema),
      502: jsonResponse("Linear teams could not be loaded.", errorSchema("linear_unavailable")),
      ...routeErrors,
    },
  }), noStore, adminRoute(), async (c) => {
    const linearConfigured = linearRoutingConfigured()
    try {
      const teams = linearConfigured ? await createLinearRoutingClient(env.linear, linearFetch).listTeams() : []
      return c.json({ linearConfigured, teams })
    } catch {
      return c.json({ error: "linear_unavailable", message: "Couldn’t load Linear teams. Check the API key and try again." }, 502)
    }
  })

  app.put(`${root}/settings/linear`, describeRoute({
    tags: ["Admin"],
    summary: "Set the Linear team for bug routing",
    description: "Routes bugs from this pipeline to the selected team. Body: { teamId: string | null }. Set the team to null to restore Slack routing for new issues.",
    responses: {
      200: jsonResponse("Linear routing settings saved.", linearRoutingSettingsSchema),
      400: jsonResponse("The selected team is not valid.", errorSchema("invalid_team")),
      409: jsonResponse("The Linear API key is not configured.", errorSchema("linear_not_configured")),
      502: jsonResponse("The team could not be verified in Linear.", errorSchema("linear_unavailable")),
      503: jsonResponse("The Linear routing settings could not be saved.", errorSchema("settings_unavailable")),
      ...routeErrors,
    },
  }), noStore, adminRoute(), async (c) => {
    const parsed = teamBody.safeParse(await c.req.json().catch(() => null))
    const invalid = () => c.json({ error: "invalid_team", message: "Choose an available Linear team." }, 400)
    if (!parsed.success) return invalid()
    const { teamId } = parsed.data
    const linearConfigured = linearRoutingConfigured()
    let linearTeam = null
    if (teamId !== null) {
      if (!linearConfigured) return c.json({ error: "linear_not_configured", message: "Set LINEAR_API_KEY on Den API before choosing a team." }, 409)
      try {
        const teams = await createLinearRoutingClient(env.linear, linearFetch).listTeams()
        linearTeam = teams.find(({ id }) => id === teamId) ?? null
      } catch {
        return c.json({ error: "linear_unavailable", message: "Couldn’t verify the Linear team. Try again." }, 502)
      }
      if (!linearTeam) return invalid()
    }
    try {
      await setLinearRoutingTeam(pipeline, teamId, normalizeDenTypeId("user", c.get("user")?.id ?? ""))
      return c.json({ linearConfigured, linearTeam })
    } catch {
      return c.json({ error: "settings_unavailable", message: "Couldn’t save the Linear team. Try again." }, 503)
    }
  })
}
