import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { test } from "node:test"
import { sandboxLinkViewSchema, sandboxRunnerDecisionSchema } from "@openwork/types/den/sandbox-link"
import { parseDeploymentSandboxLink } from "../src/sandbox-link/deployment.js"
import { bootDen, field } from "./api/harness.js"

const deployKey = randomBytes(24).toString("hex")
const url = "https://deployment.differently.example"
const projectId = "project_deployment"
const template = "deployment"
const contractCommit = "a".repeat(40)
const requiredEnv = {
  DEN_SANDBOX_LINK_URL: `${url}///`,
  DEN_SANDBOX_LINK_PROJECT_ID: projectId,
  DEN_SANDBOX_LINK_TEMPLATE: template,
  DEN_SANDBOX_LINK_API_KEY: deployKey,
}

test("deployment settings require all four values and validate optional values", () => {
  assert.equal(parseDeploymentSandboxLink({}, false), undefined)
  assert.throws(
    () => parseDeploymentSandboxLink({ DEN_SANDBOX_LINK_URL: url }, false),
    { message: "The deployment sandbox link is missing: DEN_SANDBOX_LINK_PROJECT_ID, DEN_SANDBOX_LINK_TEMPLATE, DEN_SANDBOX_LINK_API_KEY." },
  )
  assert.throws(() => parseDeploymentSandboxLink({ DEN_SANDBOX_LINK_PORT_MODE: "gateway" }, false), /DEN_SANDBOX_LINK_URL.*DEN_SANDBOX_LINK_API_KEY/)
  for (const address of ["http://127.0.0.1", "https://user@example.test", "https://example.test?", "https://example.test#"]) {
    assert.throws(() => parseDeploymentSandboxLink({ ...requiredEnv, DEN_SANDBOX_LINK_URL: address }, false), /DEN_SANDBOX_LINK_URL must be an HTTPS address/)
  }
  assert.throws(() => parseDeploymentSandboxLink({ ...requiredEnv, DEN_SANDBOX_LINK_URL: "http://differently.example" }, true), /DEN_SANDBOX_LINK_URL/)
  assert.throws(() => parseDeploymentSandboxLink({ ...requiredEnv, DEN_SANDBOX_LINK_PORT_MODE: "other" }, false), /DEN_SANDBOX_LINK_PORT_MODE/)
  assert.throws(() => parseDeploymentSandboxLink({ ...requiredEnv, DEN_SANDBOX_LINK_CONTRACT_COMMIT: "invalid" }, false), /DEN_SANDBOX_LINK_CONTRACT_COMMIT/)
  const local = parseDeploymentSandboxLink({ ...requiredEnv, DEN_SANDBOX_LINK_URL: "http://127.0.0.1:4000/" }, true)
  assert.equal(local?.url, "http://127.0.0.1:4000")
  assert.equal(local?.portMode, "native")
})

const deployment = process.env.SANDBOX_LINK_TEST_DEPLOYMENT === "cloud" ? "cloud" : "self_hosted"

test(`organization links take precedence over the deployment default on ${deployment}`, async (t) => {
  const callback = randomBytes(24).toString("hex")
  const ownKey = randomBytes(24).toString("hex")
  const den = await bootDen({ env: {
    DEN_DEPLOYMENT: deployment,
    DEN_HEADLESS_RUNNER_CALLBACK_TOKEN: callback,
    DEN_HEADLESS_RUNNER_TOKEN: randomBytes(24).toString("hex"),
    ...requiredEnv,
    DEN_SANDBOX_LINK_PORT_MODE: "gateway",
    DEN_SANDBOX_LINK_CONTRACT_COMMIT: contractCommit,
  } })
  t.after(() => den.close())
  const { resolveSandboxLink, sandboxUseStatuses } = await import("../src/sandbox-link/resolver.js")
  const { orgId, owner } = await den.createOrg(await den.signUp("Example owner"), "Example workspace")
  assert.equal((await den.setFeature(orgId, "sandboxLink", true)).status, 200)
  assert.equal((await den.setFeature(orgId, "workbotDifferently", false)).status, 200)
  const call = den.as(owner, orgId)
  const route = "/v1/org/sandbox-link"
  const response = await call("GET", route)
  assert.equal(response.status, 200)
  assert.equal(response.text.includes(deployKey), false)
  const inherited = sandboxLinkViewSchema.parse(response.body)
  assert.equal(inherited.source, "deployment")
  assert.equal(inherited.managedBy, null)
  assert.equal(inherited.editable, true)
  assert.deepEqual(inherited.link, deployment === "cloud" ? null : {
    url, projectId, template, portMode: "gateway", contractCommit, hasApiKey: true, updatedAt: null,
  })
  assert.deepEqual(inherited.uses, [
    { use: "workbot_computer", backend: "builtin", reason: "feature_off", missing: [] },
    { use: "agent_computer", backend: "differently", reason: null, missing: [] },
    { use: "cloud_computer", backend: "builtin", reason: "not_supported", missing: ["volumes", "detached_exec", "lifecycle_auto_pause"] },
    { use: "registered_tool", backend: "builtin", reason: "not_supported", missing: ["cloud_computer", "differently_executor"] },
  ])
  assert.deepEqual(await sandboxUseStatuses(orgId), inherited.uses)
  const withoutSecret = await resolveSandboxLink(orgId, "agent_computer")
  assert.deepEqual(withoutSecret, {
    use: "agent_computer", source: "deployment", managedBy: null, backend: "differently", enabled: true, reason: null, missing: [],
  })
  async function assertRunner(expectedSource: "organization" | "deployment") {
    for (const use of ["workbot_computer", "agent_computer"] as const) {
      const result = await den.request(callback, "GET", `/v1/headless/sandbox-link/${orgId}?use=${use}`)
      assert.equal(result.status, 200)
      assert.equal(result.headers.get("Cache-Control"), "no-store")
      const { link, ...policy } = sandboxRunnerDecisionSchema.parse(result.body)
      const enabled = use === "agent_computer"
      assert.deepEqual(policy, { use, enabled, portable: false, backend: enabled ? "differently" : "builtin", source: expectedSource, reason: enabled ? null : "feature_off" })
      assert.equal(link?.apiKey === (expectedSource === "deployment" ? deployKey : ownKey), true)
      assert.equal(link?.url, expectedSource === "deployment" ? url : "https://organization.differently.example")
    }
  }
  await assertRunner("deployment")
  const deploymentKeyCannotBeReused = await call("PUT", route, { url, projectId, template })
  assert.equal(deploymentKeyCannotBeReused.status, 400)
  assert.equal(field(deploymentKeyCannotBeReused.body, "error"), "api_key_required")
  const saved = await call("PUT", route, { url: "https://organization.differently.example", projectId: "project_org", template: "own", apiKey: ownKey })
  assert.equal(saved.status, 200)
  assert.equal(saved.text.includes(ownKey), false)
  assert.equal(saved.text.includes(deployKey), false)
  assert.equal(field(saved.body, "source"), "organization")
  assert.equal(field(saved.body, "link", "template"), "own")
  await assertRunner("organization")
  const removed = await call("DELETE", route)
  assert.equal(removed.status, 200)
  assert.equal(removed.text.includes(ownKey), false)
  assert.equal(removed.text.includes(deployKey), false)
  assert.deepEqual(removed.body, inherited)
  await assertRunner("deployment")
})
