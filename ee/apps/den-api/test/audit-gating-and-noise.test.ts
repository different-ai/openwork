import assert from "node:assert/strict"
import { describe, test } from "node:test"

process.env.OPENWORK_DEV_MODE ??= "1"
process.env.DB_MODE ??= "mysql"
process.env.DATABASE_URL ??= "mysql://root:password@127.0.0.1:3306/openwork_den"
process.env.DEN_DB_ENCRYPTION_KEY ??= "local-dev-db-encryption-key-please-change-1234567890"
process.env.BETTER_AUTH_SECRET ??= "local-dev-secret-not-for-production-use!!"
process.env.BETTER_AUTH_URL ??= "http://localhost:8790"

const { getAuditEntitlement, isSandboxGrantedEnterprisePlan } = await import("../src/entitlements.js")
const {
  findAuditRouteDeclaration,
  HIGH_VOLUME_EXCLUSIONS,
  shouldSkipUnauthenticatedTenantPlatformAudit,
} = await import("../src/audit/routes/index.js")

describe("getAuditEntitlement", () => {
  test("enables audit capture for manual and stripe enterprise organizations", () => {
    assert.deepEqual(
      getAuditEntitlement({ plan: { tier: "enterprise", source: "manual" } }, false),
      { enabled: true, source: "enterprise_plan" },
    )
    assert.deepEqual(
      getAuditEntitlement({
        plan: { tier: "enterprise", source: "manual", grandfatheredAt: "2026-06-12T23:07:51.398000Z" },
      }, false),
      { enabled: true, source: "enterprise_plan" },
    )
    assert.deepEqual(
      getAuditEntitlement({ plan: { tier: "enterprise", source: "stripe" } }, false),
      { enabled: true, source: "enterprise_plan" },
    )
  })

  test("grandfathered Enterprise keeps plan-based audit only on self-hosted deployments", () => {
    const metadata = { plan: { tier: "enterprise", source: "grandfathered", grandfatheredAt: "2026-06-12T23:07:51.398000Z" } }
    for (const input of [metadata, JSON.stringify(metadata)]) {
      assert.deepEqual(getAuditEntitlement(input, false, "cloud"), { enabled: false, source: "none" })
      assert.deepEqual(getAuditEntitlement(input, false, "self_hosted"), { enabled: true, source: "enterprise_plan" })
      assert.deepEqual(getAuditEntitlement(input, true, "self_hosted"), { enabled: true, source: "self_hosted" })
    }
    for (const tier of ["free", "team"]) {
      assert.equal(getAuditEntitlement({ plan: { tier, source: "grandfathered" } }, false, "self_hosted").enabled, false)
    }
  })

  test("excludes sandbox, team and free organizations from audit capture", () => {

    const sandboxMetadata = {
      plan: { tier: "enterprise", source: "manual", endsAt: "2026-12-15", seats: 10 },
      sandboxPlanEndsAt: "2026-12-15",
    }
    assert.equal(isSandboxGrantedEnterprisePlan(sandboxMetadata), true)
    assert.deepEqual(
      getAuditEntitlement(sandboxMetadata, false),
      { enabled: false, source: "none" },
    )

    // Converted sandbox with a separate admin Enterprise grant is entitled.
    const convertedSandboxMetadata = {
      plan: { tier: "enterprise", source: "manual", endsAt: "2027-12-31", seats: 50 },
      sandboxPlanEndsAt: "2026-12-15",
    }
    assert.equal(isSandboxGrantedEnterprisePlan(convertedSandboxMetadata), false)
    assert.deepEqual(
      getAuditEntitlement(convertedSandboxMetadata, false),
      { enabled: true, source: "enterprise_plan" },
    )

    assert.deepEqual(getAuditEntitlement({ plan: { tier: "team", source: "stripe" } }, false), { enabled: false, source: "none" })
    assert.deepEqual(getAuditEntitlement({ plan: { tier: "free", source: "manual" } }, false), { enabled: false, source: "none" })
    assert.deepEqual(getAuditEntitlement(null, false), { enabled: false, source: "none" })
  })

  test("always enables audit capture when self-hosted installation entitlement is explicitly enabled", () => {
    assert.deepEqual(
      getAuditEntitlement({ plan: { tier: "free", source: "default" } }, true),
      { enabled: true, source: "self_hosted" },
    )
  })
})

describe("unauthenticated tenant 401 platform audit suppression", () => {
  test("skips unauthenticated 401s on tenant classes", () => {
    for (const auditClass of ["tenant_read", "tenant_access", "tenant_change", "tenant_external", "tenant_job", "tenant_signal"] as const) {
      assert.equal(shouldSkipUnauthenticatedTenantPlatformAudit(auditClass, 401, false), true)
      assert.equal(shouldSkipUnauthenticatedTenantPlatformAudit(auditClass, 401, true), false)
      assert.equal(shouldSkipUnauthenticatedTenantPlatformAudit(auditClass, 403, false), false)
      assert.equal(shouldSkipUnauthenticatedTenantPlatformAudit(auditClass, 200, false), false)
    }
  })

  test("never skips platform-class 401s (sign-in, admin, maintenance)", () => {
    assert.equal(shouldSkipUnauthenticatedTenantPlatformAudit("platform", 401, false), false)
  })
})

describe("high-volume audit route classification", () => {
  test("excludes high-volume public discovery and profile/org polling routes", () => {
    for (const path of [
      "/v1/app-version",
      "/v1/me",
      "/v1/me/orgs",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/api/auth",
      "/.well-known/oauth-protected-resource/mcp/agent",
      "/openapi.json",
      "/docs",
    ]) {
      const decl = findAuditRouteDeclaration("GET", path)
      assert.equal(decl?.class, "excluded_high_volume", `GET ${path}`)
      assert.equal(
        HIGH_VOLUME_EXCLUSIONS.some((entry) => entry.method === "GET" && entry.path === path),
        true,
        `HIGH_VOLUME_EXCLUSIONS should contain GET ${path}`,
      )
    }
  })

  test("classifies remote session progress heartbeats as tenant_signal and polled list reads as tenant_read", () => {
    assert.equal(findAuditRouteDeclaration("POST", "/v1/remote-session-commands/:id/session")?.class, "tenant_signal")
    assert.equal(findAuditRouteDeclaration("GET", "/v1/automations")?.class, "tenant_read")
    assert.equal(findAuditRouteDeclaration("GET", "/v1/personal-agents")?.class, "tenant_read")
    assert.equal(findAuditRouteDeclaration("GET", "/v1/personal-agents/:id/standing-chat")?.class, "tenant_read")
    assert.equal(findAuditRouteDeclaration("GET", "/v1/personal-agents/:id/requests")?.class, "tenant_read")
    assert.equal(findAuditRouteDeclaration("POST", "/internal/audit/retention/prune")?.class, "platform")
  })
})
