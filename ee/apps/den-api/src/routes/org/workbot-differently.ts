import {
  workbotDifferentlyConnectionInputSchema,
  workbotDifferentlyConnectionViewSchema,
  workbotDifferentlyTestSchema,
} from "@openwork/types/den/workbot-differently"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, validator } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { orgMemberRoute, requireOrgPermission, userSessionRoute } from "../../middleware/index.js"
import { refuseMachineSecrets, SECURE_ENTRY_REQUIRED } from "../../middleware/refuse-machine-secrets.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { checkRateLimit } from "../../utils/rate-limit.js"
import {
  readWorkbotDifferentlyConnection,
  removeWorkbotDifferentlyConnection,
  saveWorkbotDifferentlyConnection,
  testWorkbotDifferentlyConnection,
} from "../../workbot/differently-connection.js"
import type { OrgRouteVariables } from "./shared.js"
import { featureDisabledSchema, requireWorkbotSettingsRead } from "./workbot-settings.js"

const connectionPath = "/v1/org/workbot-settings/differently"
const authResponses = {
  401: jsonResponse("Authentication required.", unauthorizedSchema),
  403: jsonResponse("The caller lacks permission or needs to sign in again.", forbiddenSchema),
  404: jsonResponse("The organization was not found, or Differently is off.", z.union([featureDisabledSchema, notFoundSchema])),
}
const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}
const requireDifferently = requireFeature("workbotDifferently")
const addressNotAllowedSchema = z.object({ error: z.literal("address_not_allowed"), message: z.string() })
const keyRequiredSchema = z.object({ error: z.literal("api_key_required"), message: z.string() })
const secureEntryRequiredSchema = z.object({ error: z.literal(SECURE_ENTRY_REQUIRED.error), message: z.string() })
const invalidRequest = { error: "invalid_request", message: "Check your connection settings and try again.", details: [] } as const
const requireJson: MiddlewareHandler = async (c, next) => {
  try {
    await c.req.json()
  } catch {
    return c.json(invalidRequest, 400)
  }
  await next()
}
const validateConnection = validator("json", workbotDifferentlyConnectionInputSchema, (result, c) => {
  if (!result.success) return c.json(invalidRequest, 400)
})
const keyRequired = { error: "api_key_required", message: "Enter a project key for this address." } as const
const addressNotAllowed = { error: "address_not_allowed", message: "Enter an allowed HTTPS address without credentials, a query, or a fragment." } as const

export function registerOrgWorkbotDifferentlyRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    connectionPath,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Get the Workbot computers connection",
      description: "Returns the active organization's saved settings without the key. Requires View OpenWork Models settings or Manage OpenWork Models.",
      responses: {
        200: jsonResponse("The saved connection, without the project key.", workbotDifferentlyConnectionViewSchema),
        ...authResponses,
      },
    }),
    noStore,
    orgMemberRoute(),
    requireDifferently,
    requireWorkbotSettingsRead,
    userSessionRoute(),
    async (c) => c.json(await readWorkbotDifferentlyConnection(c.get("organizationContext").organization.id)),
  )

  app.put(
    connectionPath,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Save the Workbot computers connection",
      description: "Saves the settings for the active organization. If the address stays the same, leave the key out to keep it. Requires Manage OpenWork Models.",
      responses: {
        200: jsonResponse("The saved connection, without the project key.", workbotDifferentlyConnectionViewSchema),
        400: jsonResponse("Enter a valid address and provide a project key when setting up or changing the address.", z.union([invalidRequestSchema, addressNotAllowedSchema, keyRequiredSchema, secureEntryRequiredSchema])),
        ...authResponses,
      },
    }),
    noStore,
    orgMemberRoute(),
    requireDifferently,
    requireOrgPermission("inference.manage"),
    refuseMachineSecrets(["apiKey"]),
    userSessionRoute(),
    requireJson,
    validateConnection,
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const saved = await saveWorkbotDifferentlyConnection(organization.id, currentMember.id, c.req.valid("json"))
      if ("view" in saved) return c.json(saved.view)
      return c.json(saved.error === "address_not_allowed" ? addressNotAllowed : keyRequired, 400)
    },
  )

  app.post(
    `${connectionPath}/test`,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Test the Workbot computers connection",
      description: "Checks the settings in this request without saving them. Runs up to ten tests per organization in five minutes. Requires Manage OpenWork Models.",
      responses: {
        200: jsonResponse("The result of checking the address, key, project, template, and pool.", workbotDifferentlyTestSchema),
        400: jsonResponse("Enter valid settings and provide a project key when setting up or changing the address.", z.union([invalidRequestSchema, keyRequiredSchema, secureEntryRequiredSchema])),
        ...authResponses,
        429: jsonResponse("The organization has reached the test limit.", z.object({ error: z.literal("rate_limited"), retryAfterSeconds: z.number() })),
      },
    }),
    noStore,
    orgMemberRoute(),
    requireDifferently,
    requireOrgPermission("inference.manage"),
    refuseMachineSecrets(["apiKey"]),
    userSessionRoute(),
    requireJson,
    validateConnection,
    async (c) => {
      const { organization } = c.get("organizationContext")
      const retryAfterSeconds = await checkRateLimit(`workbot-differently-test:${organization.id}`, 10, 5 * 60_000, Date.now())
      if (retryAfterSeconds !== null) {
        c.header("Retry-After", String(retryAfterSeconds))
        return c.json({ error: "rate_limited", retryAfterSeconds }, 429)
      }
      const checked = await testWorkbotDifferentlyConnection(organization.id, c.req.valid("json"))
      return "result" in checked ? c.json(checked.result) : c.json(keyRequired, 400)
    },
  )

  app.delete(
    connectionPath,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Remove the Workbot computers connection",
      description: "Removes the active organization's saved settings and key. If there is no connection, nothing changes. Requires Manage OpenWork Models.",
      responses: {
        200: jsonResponse("There is no longer a saved connection.", workbotDifferentlyConnectionViewSchema),
        ...authResponses,
      },
    }),
    noStore,
    orgMemberRoute(),
    requireDifferently,
    requireOrgPermission("inference.manage"),
    userSessionRoute(),
    async (c) => {
      await removeWorkbotDifferentlyConnection(c.get("organizationContext").organization.id)
      return c.json({ connection: null })
    },
  )
}
