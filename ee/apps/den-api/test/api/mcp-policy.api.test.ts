import assert from "node:assert/strict"
import { after, test } from "node:test"
import { findTargetHandler } from "hono/utils/handler"
import { ALLOWED_METHODS } from "hono-openapi"
import { bootDen, field } from "./harness.js"
import { buildMcpCatalog, loadOpenApiDocument } from "../../src/mcp/catalog.js"
import { filterPersonalAgents } from "../../src/mcp/catalog-availability.js"
import { findDeadMcpSearchAliases, isMcpOperationAllowed, type OpenApiOperation } from "../../src/mcp/policy.ts"
import { openWorkConnectionTools, personalAgentMutationPolicy, widensAgentAccess } from "../../src/personal-agents/openwork-operation-policy.js"

type OpenApiDocument = { paths: Record<string, Record<string, OpenApiOperation>> }

const den = await bootDen()
after(() => den.close())
const { requireUserSessionMiddleware } = await import("../../src/middleware/current-user.js")
const { machineSecretGuard } = await import("../../src/middleware/refuse-machine-secrets.js")
// Schema-only requests do not await Better Auth's resource-registry startup.
await import("../../src/auth.js").then(({ auth }) => auth.$context)
const response = await den.request(null, "GET", "/openapi.json?public=1")
assert.equal(response.status, 200)
const document: OpenApiDocument = JSON.parse(response.text)
const app = await import("../../src/app.js").then((module) => module.default)
const catalog = buildMcpCatalog(await loadOpenApiDocument(app, undefined))

test("every operation in the live OpenAPI document declares its MCP exposure", async () => {
  const raw = await den.request(null, "GET", "/openapi.json")
  assert.equal(raw.status, 200)
  const full: OpenApiDocument = JSON.parse(raw.text)
  const invalid = Object.entries(full.paths).flatMap(([path, pathItem]) =>
    Object.entries(pathItem).flatMap(([method, operation]) => {
      if (!ALLOWED_METHODS.some((allowed) => allowed === method.toUpperCase())) return []
      return typeof operation["x-mcp"] === "boolean"
        && (operation["x-mcp-reason"] === undefined || typeof operation["x-mcp-reason"] === "string")
        ? [] : [`${method.toUpperCase()} ${path}`]
    }))
  assert.deepEqual(invalid, [], 'Declare boolean "x-mcp" and, if provided, string "x-mcp-reason"')
})

function requiresSecret(schema: unknown, fields: readonly string[], seen = new Set<unknown>()): boolean {
  if (seen.has(schema)) return false
  const ancestors = new Set(seen).add(schema)
  const required = field(schema, "required")
  if (Array.isArray(required) && fields.some((name) => required.includes(name))) return true
  const ref = field(schema, "$ref")
  if (typeof ref === "string" && ref.startsWith("#/")) {
    const keys = ref.slice(2).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    if (requiresSecret(field(document, ...keys), fields, ancestors)) return true
  }
  const all = field(schema, "allOf")
  if (Array.isArray(all) && all.some((part: unknown) => requiresSecret(part, fields, ancestors))) return true
  return ["oneOf", "anyOf"].some((key) => {
    const alternatives = field(schema, key)
    return Array.isArray(alternatives) && alternatives.length > 0
      && alternatives.every((part: unknown) => requiresSecret(part, fields, ancestors))
  })
}

test("MCP operations do not require a user session or private secret input", () => {
  const unreachable = catalog.flatMap(({ method, path, operation }) => {
    const routes = app.routes.filter((route) => {
      if (route.method !== method && route.method !== "ALL") return false
      return route.path.replace(/:([^/{?]+)(?:\{[^}]+\})?\??/g, "{$1}") === path
    })
    assert.ok(routes.length, `No Hono route matched ${method} ${path}`)
    const schema = field(operation.requestBody, "content", "application/json", "schema")
    return routes.flatMap(({ handler }) => {
      const target = findTargetHandler(handler)
      if (target === requireUserSessionMiddleware) return [`${method} ${path} requires a user session`]
      const guard = machineSecretGuard(target)
      if (guard && (guard.required || requiresSecret(schema, guard.fields))) {
        return [`${method} ${path} requires private secret input`]
      }
      return []
    })
  })
  assert.deepEqual(unreachable, [])
})

test("every OpenWork MCP mutation has a personal-agent domain policy", () => {
  const unclassified = catalog.filter(({ method, path }) => method !== "GET" && !personalAgentMutationPolicy(path))
  assert.deepEqual(unclassified.map(({ method, path }) => `${method} ${path}`), [])
})

test("personal-agent connector writes remain subject to connector permissions", () => {
  for (const provider of ["google-workspace", "microsoft-365"]) {
    const path = `/v1/capabilities/${provider}/calendar-events`
    const tool = findTool("post", path)
    assert.ok(tool, `POST ${path} is in the MCP catalog`)
    assert.equal(widensAgentAccess(tool, {}, "pga_fixture"), null, path)
  }
})

test("personal agents cannot change legacy LLM providers", () => {
  const tool = findTool("patch", "/v1/llm-providers/{llmProviderId}")
  assert.ok(tool)
  assert.equal(widensAgentAccess(tool, {}, "pga_fixture"), "An agent cannot change your organization's LLM providers or model access.")
})

test("the public contract does not alter Den's raw cached specification", async () => {
  const raw = await den.request(null, "GET", "/openapi.json")
  assert.equal(raw.status, 200)
  const full: OpenApiDocument = JSON.parse(raw.text)
  const internal = (input: OpenApiDocument) => Object.values(input.paths).flatMap(Object.values).filter((operation) => operation.tags?.includes("Internal"))
  assert.ok(internal(full).length > 0)
  assert.equal(internal(document).length, 0)
  const repeated = await den.request(null, "GET", "/openapi.json?public=1")
  assert.deepEqual(JSON.parse(repeated.text), document)
})

function mcpAllowed(document: OpenApiDocument, method: string, path: string) {
  const operation = document.paths[path]?.[method]
  assert.ok(operation, `${method.toUpperCase()} ${path} is in the OpenAPI snapshot`)
  return isMcpOperationAllowed({ method, path, operation })
}

test("browser flows and private credential entry stay out of MCP", () => {
  const excluded = [
    ["get", "/v1/me/invitations"],
    ["get", "/v1/me/sso-sign-in"],
    ["post", "/v1/orgs/invitations/accept"],
    ["post", "/v1/cloud-coding/approvals/{approvalId}/decision"],
    ["post", "/v1/cloud-coding/github/callback"],
    ["post", "/v1/cloud-coding/github/install/start"],
    ["post", "/v1/cloud-coding/github/link/start"],
    ["post", "/v1/plugins/anthropic-skills/preview"],
    ["post", "/v1/plugins/anthropic-skills/import"],
    ["post", "/v1/llm-providers/test-connection"],
    ["put", "/v1/llm-providers/{llmProviderId}/my-credential"],
    ["put", "/v1/llm-providers/{llmProviderId}/member-credentials/{orgMembershipId}"],
  ]
  for (const [method, path] of excluded) {
    const label = `${method.toUpperCase()} ${path}`
    const operation = document.paths[path]?.[method]
    assert.equal(operation?.["x-mcp"], false, label)
    assert.ok(operation?.["x-mcp-reason"], label)
    assert.equal(findTool(method, path), undefined, label)
  }
  for (const [method, path] of [
    ["post", "/v1/inference-providers"],
    ["patch", "/v1/inference-providers/{inferenceProviderId}"],
    ["patch", "/v1/llm-providers/{llmProviderId}"],
  ]) assert.ok(findTool(method, path), `${method.toUpperCase()} ${path}`)
})

test("MCP agents can plan, prepare and follow managed deployments but never remove them or act as the installer", () => {
  assert.equal(mcpAllowed(document, "get", "/v1/managed-deployments/configuration"), true)
  assert.equal(mcpAllowed(document, "get", "/v1/managed-deployments"), true)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments"), true)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments/{deploymentId}/launch"), true)

  assert.equal(mcpAllowed(document, "delete", "/v1/managed-deployments/{deploymentId}"), false)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments/{deploymentId}/configuration-changes"), false)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments/{deploymentId}/runs/{runId}/approval-check"), false)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments/{deploymentId}/runs/{runId}/enroll"), false)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments/{deploymentId}/runs/{runId}/events"), false)
  assert.equal(mcpAllowed(document, "post", "/v1/managed-deployments/{deploymentId}/heartbeat"), false)
})

test("MCP agents can read permission sets but never create, change or delete them", () => {
  assert.equal(mcpAllowed(document, "post", "/v1/permissions/sets"), false)
  assert.equal(mcpAllowed(document, "put", "/v1/permissions/sets/{permissionSetId}/permissions"), false)
  assert.equal(mcpAllowed(document, "delete", "/v1/permissions/sets/{permissionSetId}"), false)

  assert.equal(mcpAllowed(document, "get", "/v1/permissions/catalog"), true)
  assert.equal(mcpAllowed(document, "get", "/v1/permissions/sets"), true)
  assert.equal(mcpAllowed(document, "get", "/v1/permissions/sets/{permissionSetId}"), true)
})

test("MCP agents can only prepare removing a connection, never call the dashboard's DELETE", () => {
  assert.equal(document.paths["/v1/mcp-connections/{connectionId}/removal-request"]?.post?.operationId, "requestMcpConnectionRemoval")
  assert.equal(mcpAllowed(document, "post", "/v1/mcp-connections/{connectionId}/removal-request"), true)
  assert.equal(mcpAllowed(document, "get", "/v1/mcp-connections"), true)

  assert.equal(mcpAllowed(document, "delete", "/v1/mcp-connections/{connectionId}"), false)
  assert.equal(mcpAllowed(document, "delete", "/v1/mcp-connections/by-key/{externalKey}"), false)
})

const providers = "/v1/inference-providers"
const provider = `${providers}/{inferenceProviderId}`
const gatewayWrites = [
  ["patch", provider],
  ["post", `${provider}/access-grants`],
  ["patch", `${provider}/access-grants/{grantId}`],
  ["delete", `${provider}/access-grants/{grantId}`],
  ["post", `${provider}/model-groups`],
  ["patch", `${provider}/model-groups/{groupId}`],
  ["delete", `${provider}/model-groups/{groupId}`],
  ["post", `${provider}/litellm/sync`],
  ["post", `${provider}/truefoundry/sync`],
]
const agentRunPaths = ["/v1/personal-agents/{id}/runs", "/v1/personal-agents/{id}/runs/{runId}"]
const readPaths = [
  providers,
  provider,
  `${provider}/models`,
  `${provider}/model-groups`,
  `${provider}/credential-sets`,
  `${provider}/access-grants`,
  "/v1/gateway/usage/me",
  `${providers}/usage`,
  "/v1/gateway/usage-limits/me",
  "/v1/gateway/usage-limits/members",
  "/v1/gateway/usage-limit-policies",
  "/v1/org/auto-routers",
  "/v1/org/auto-router/mine",
  "/v1/org/auto-router/options",
  "/v1/workflow-runs",
  ...agentRunPaths,
]

function findTool(method: string, path: string) {
  return catalog.find((tool) => tool.method === method.toUpperCase() && tool.path === path)
}

test("the real MCP catalog exposes Gateway matrix operations, observability, Smart Routers and run history", () => {
  for (const [method, path] of [...readPaths.map((path) => ["get", path]), ...gatewayWrites]) {
    const label = `${method.toUpperCase()} ${path}`
    assert.equal(mcpAllowed(document, method, path), true, label)
    assert.equal(findTool(method, path)?.operation["x-mcp"], true, label)
  }
  for (const suffix of ["litellm/sync", "truefoundry/sync"]) {
    const aliases = findTool("post", `${provider}/${suffix}`)?.operation["x-mcp-search-aliases"]
    assert.ok(Array.isArray(aliases) && aliases.length > 0, suffix)
  }
})

test("credential, browser-only, destructive provider and legacy grant routes stay out of MCP", () => {
  const oauthPaths = Object.keys(document.paths).filter((path) => path.startsWith(`${providers}/`) && /\/oauth(?:\/|$)/.test(path))
  assert.ok(oauthPaths.includes(`${providers}/oauth/callback`))
  assert.ok(oauthPaths.includes(`${provider}/oauth/start`))
  assert.ok(oauthPaths.includes(`${provider}/oauth`))
  const resetPath = `${provider}/truefoundry/members/{memberId}/reset-tokens`
  const excluded = [
    ["get", `${provider}/connect`],
    ["post", `${providers}/aws-external-id`],
    ["post", `${providers}/test-connection`],
    ["get", `${providers}/member-connections`],
    ["post", `${provider}/credential-sets`],
    ["patch", `${provider}/credential-sets/{credentialSetId}`],
    ["delete", `${provider}/credential-sets/{credentialSetId}`],
    ["delete", `${provider}/access/{grantId}`],
    ["delete", provider],
    ["post", `${providers}/custom`],
    ["post", `${providers}/custom/discover-models`],
    ["post", `${providers}/custom/test-connection`],
    ["patch", `${provider}/custom`],
    ["post", `${providers}/litellm`],
    ["patch", `${provider}/litellm`],
    ["put", `${provider}/litellm/member-key`],
    ["post", `${providers}/truefoundry`],
    ["patch", `${provider}/truefoundry`],
    ["post", resetPath],
    ["get", "/v1/org/auto-router/connect"],
    ...oauthPaths.flatMap((path) => Object.keys(document.paths[path]).map((method) => [method, path])),
  ]
  for (const [method, path] of excluded) {
    const label = `${method.toUpperCase()} ${path}`
    assert.equal(mcpAllowed(document, method, path), false, label)
    assert.equal(findTool(method, path), undefined, label)
  }
  assert.equal(document.paths[resetPath].post["x-mcp-search-aliases"], undefined)
})

test("personal agent run history is feature-gated and autonomous agents cannot mutate the Gateway matrix", () => {
  for (const enabled of [false, true]) {
    const available = filterPersonalAgents(catalog, enabled)
    for (const path of agentRunPaths) assert.equal(available.some((tool) => tool.path === path), enabled, path)
  }
  const agentTools = new Set(openWorkConnectionTools(catalog).map((tool) => tool.name))
  for (const [method, path] of gatewayWrites) {
    const tool = findTool(method, path)
    assert.ok(tool)
    assert.equal(agentTools.has(tool.name), false, tool.name)
    assert.match(widensAgentAccess(tool, {}, "pga_fixture") ?? "", /cannot change.*AI Gateway/)
  }
  const models = findTool("get", `${provider}/models`)
  assert.ok(models)
  assert.equal(agentTools.has(models.name), true)
  assert.equal(widensAgentAccess(models, {}, "pga_fixture"), null)
})

test("no OpenAPI route declares dead x-mcp-search-aliases while excluded from MCP", async () => {
  const raw = await den.request(null, "GET", "/openapi.json")
  assert.equal(raw.status, 200)
  const full: OpenApiDocument = JSON.parse(raw.text)
  assert.deepEqual(findDeadMcpSearchAliases(full.paths), [])
  assert.deepEqual(findDeadMcpSearchAliases(document.paths), [])

  assert.deepEqual(
    findDeadMcpSearchAliases({
      "/v1/inference-providers/{id}/sync": {
        post: {
          operationId: "syncProvider",
          tags: ["Inference Providers"],
          "x-mcp-search-aliases": ["sync provider models"],
        },
      },
      "/v1/inference-providers/{id}/reset": {
        post: {
          operationId: "resetProvider",
          tags: ["Inference Providers"],
          "x-mcp": false,
          "x-mcp-search-aliases": ["reset provider"],
        },
      },
      "/v1/inference-providers/{id}/models": {
        get: {
          operationId: "listProviderModels",
          tags: ["Inference Providers"],
          "x-mcp": true,
          "x-mcp-search-aliases": ["list provider models"],
        },
      },
    }),
    [
      "POST /v1/inference-providers/{id}/reset",
      "POST /v1/inference-providers/{id}/sync",
    ],
  )
})
