import {
  sandboxLinkInputSchema,
  sandboxLinkViewSchema,
  sandboxLinkTestSchema,
} from "@openwork/types/den/sandbox-link"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, validator } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { orgMemberRoute, requireOrgPermission, userSessionRoute } from "../../middleware/index.js"
import { refuseMachineSecrets, SECURE_ENTRY_REQUIRED } from "../../middleware/refuse-machine-secrets.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { checkRateLimit } from "../../utils/rate-limit.js"
import { readSandboxLinkView } from "../../sandbox-link/resolver.js"
import { removeAdminSandboxLink, saveAdminSandboxLink } from "../../sandbox-link/store.js"
import { testSandboxLinkConnection } from "../../sandbox-link/test-connection.js"
import type { OrgRouteVariables } from "./shared.js"

const connectionPath = "/v1/org/sandbox-link"
const featureDisabledSchema = z.object({ error: z.literal("feature_disabled"), feature: z.literal("sandboxLink") })
const authResponses = {
  401: jsonResponse("Authentication required.", unauthorizedSchema),
  403: jsonResponse("The caller lacks permission or needs to sign in again.", forbiddenSchema),
  404: jsonResponse("The organization was not found, or the sandbox link is off.", z.union([featureDisabledSchema, notFoundSchema])),
}
const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}
const requireSandboxLink = requireFeature("sandboxLink")
const managedByConfigSchema = z.object({ error: z.literal("managed_by_config"), message: z.string() })
const configConflictResponse = jsonResponse("The sandbox link is managed by configuration as code.", managedByConfigSchema)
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
const validateConnection = validator("json", sandboxLinkInputSchema, (result, c) => {
  if (!result.success) return c.json(invalidRequest, 400)
})
const managedByConfig = { error: "managed_by_config", message: "Change this sandbox link in your configuration files." } as const
const keyRequired = { error: "api_key_required", message: "Enter a project key for this address." } as const
const addressNotAllowed = { error: "address_not_allowed", message: "Enter an allowed HTTPS address without credentials, a query, or a fragment." } as const

export function registerOrgSandboxLinkRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    connectionPath,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Get the organization sandbox link",
      description: "Returns the active organization's saved settings without the key. Requires permission to view computers.",
      responses: {
        200: jsonResponse("The current sandbox link, without the project key.", sandboxLinkViewSchema),
        ...authResponses,
      },
    }),
    noStore,
    orgMemberRoute(),
    requireSandboxLink,
    requireOrgPermission("computers.view"),
    userSessionRoute(),
    async (c) => c.json(await readSandboxLinkView(c.get("organizationContext").organization.id)),
  )

  app.put(
    connectionPath,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Save the organization sandbox link",
      description: "Saves the settings for the active organization. If the address stays the same, leave the key out to keep it. Requires permission to update the organization.",
      responses: {
        200: jsonResponse("The current sandbox link, without the project key.", sandboxLinkViewSchema),
        400: jsonResponse("Enter a valid address and provide a project key when setting up or changing the address.", z.union([invalidRequestSchema, addressNotAllowedSchema, keyRequiredSchema, secureEntryRequiredSchema])),
        ...authResponses,
        409: configConflictResponse,
      },
    }),
    noStore,
    orgMemberRoute(),
    requireSandboxLink,
    requireOrgPermission("organization.update"),
    refuseMachineSecrets(["apiKey"]),
    userSessionRoute(),
    requireJson,
    validateConnection,
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const saved = await saveAdminSandboxLink(organization.id, currentMember.id, c.req.valid("json"))
      if ("ok" in saved) return c.json(await readSandboxLinkView(organization.id))
      if (saved.error === "managed_by_config") return c.json(managedByConfig, 409)
      return c.json(saved.error === "address_not_allowed" ? addressNotAllowed : keyRequired, 400)
    },
  )

  app.post(
    `${connectionPath}/test`,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Test the organization sandbox link",
      description: "Checks the settings in this request without saving them. Runs up to ten tests per organization in five minutes. Requires permission to update the organization.",
      responses: {
        200: jsonResponse("The result of checking the address, key, project, template, and pool.", sandboxLinkTestSchema),
        400: jsonResponse("Enter valid settings and provide a project key when setting up or changing the address.", z.union([invalidRequestSchema, keyRequiredSchema, secureEntryRequiredSchema])),
        ...authResponses,
        429: jsonResponse("The organization has reached the test limit.", z.object({ error: z.literal("rate_limited"), retryAfterSeconds: z.number() })),
      },
    }),
    noStore,
    orgMemberRoute(),
    requireSandboxLink,
    requireOrgPermission("organization.update"),
    refuseMachineSecrets(["apiKey"]),
    userSessionRoute(),
    requireJson,
    validateConnection,
    async (c) => {
      const { organization } = c.get("organizationContext")
      const retryAfterSeconds = await checkRateLimit(`sandbox-link-test:${organization.id}`, 10, 5 * 60_000, Date.now())
      if (retryAfterSeconds !== null) {
        c.header("Retry-After", String(retryAfterSeconds))
        return c.json({ error: "rate_limited", retryAfterSeconds }, 429)
      }
      const checked = await testSandboxLinkConnection(organization.id, c.req.valid("json"))
      return "result" in checked ? c.json(checked.result) : c.json(keyRequired, 400)
    },
  )

  app.delete(
    connectionPath,
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Remove the organization sandbox link",
      description: "Removes the active organization's saved settings and key. If there is no connection, nothing changes. Requires permission to update the organization.",
      responses: {
        200: jsonResponse("The current sandbox link, without the project key.", sandboxLinkViewSchema),
        ...authResponses,
        409: configConflictResponse,
      },
    }),
    noStore,
    orgMemberRoute(),
    requireSandboxLink,
    requireOrgPermission("organization.update"),
    userSessionRoute(),
    async (c) => {
      const { organization } = c.get("organizationContext")
      const removed = await removeAdminSandboxLink(organization.id)
      if ("error" in removed) return c.json(managedByConfig, 409)
      return c.json(await readSandboxLinkView(organization.id))
    },
  )
}
