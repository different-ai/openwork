import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import type { DeploymentApplyResult } from "../../src/config-blobs/deployment-apply.js"
import { bootDen, field } from "./harness.js"

const owner = "owner@example.test"
const issuer = "https://idp.example.test"
const setupCode = randomBytes(18).toString("base64url")
const clientSecret = randomBytes(24).toString("hex")
const domainToken = randomBytes(24).toString("hex")
const domainTokenBinding = "OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN"
const explicitSecretBinding = "OPENWORK_IMPORT_SSO_EXPLICIT_CLIENT_SECRET"
const txtName = "_openwork-sso-v1-5988f7d8954b66deaddd6481.example.test"
const resultKeys = ["blocked", "changeRequestId", "errors", "skipped", "status", "summary", "warnings"]
const clientBindings = {
  OPENWORK_IMPORT_SSO_COMPANY_CLIENT_ID: "client-fixture",
  OPENWORK_IMPORT_SSO_COMPANY_CLIENT_SECRET: clientSecret,
}

const den = await bootDen({ env: {
  DEN_ORG_MODE: "single_org",
  DEN_SINGLE_ORG_NAME: "Example Co",
  DEN_SINGLE_ORG_SLUG: "default",
  DEN_SINGLE_ORG_OWNER_EMAILS: owner,
  DEN_BOOTSTRAP_ADMIN_EMAILS: owner,
  DEN_SINGLE_ORG_ALLOW_PUBLIC_SIGNUP: "false",
  DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: setupCode,
  DEN_DEPLOYMENT: "self_hosted",
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: "OPENWORK_IMPORT_*",
} })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { AuthUserTable, ConfigChangeRequestTable, OrganizationTable, SsoConnectionTable } = await import("@openwork-ee/den-db/schema")

function file(enabled: boolean, secretBinding?: string) {
  return JSON.stringify({ areas: {
    settings: { "auth-security": { specVersion: 1, items: [{
      key: "company",
      name: "Company SSO",
      spec: {
        kind: "sso-connection",
        protocol: "oidc",
        issuer,
        domains: ["example.test"],
        enabled,
        oidc: {
          clientId: "client-fixture",
          ...(secretBinding ? { clientSecret: { env: secretBinding } } : {}),
          skipDiscovery: true,
          authorizationEndpoint: `${issuer}/authorize`,
          tokenEndpoint: `${issuer}/token`,
          jwksEndpoint: `${issuer}/jwks`,
          userInfoEndpoint: `${issuer}/userinfo`,
        },
      },
    }] } },
  } })
}

function parseLine(line: string): unknown {
  try { return JSON.parse(line) } catch { return undefined }
}

function resultLine(value: unknown): value is Pick<DeploymentApplyResult, "blocked" | "changeRequestId" | "errors" | "skipped" | "status" | "summary" | "warnings"> {
  return typeof value === "object" && value !== null && Object.keys(value).sort().join(",") === resultKeys.join(",")
}

async function command(verb: "plan" | "apply", contents: string, code: number, bindings: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "den-config-"))
  try {
    const path = join(dir, "org.json")
    writeFileSync(path, contents)
    const environment = { ...process.env }
    delete environment.DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST
    for (const name of Object.keys(environment)) {
      if (name.startsWith("OPENWORK_IMPORT_SSO_COMPANY_") || name === explicitSecretBinding) delete environment[name]
    }
    Object.assign(environment, bindings)
    const proc = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "src/config-blobs/deployment-apply-cli.ts", verb, "--file", path], {
      env: environment, timeout: 30000,
    })
    let stdout = "", stderr = ""
    const status = await new Promise<number | null>((resolve, reject) => {
      proc.on("error", reject)
      proc.on("close", resolve)
      proc.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk })
      proc.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk })
    })
    const fixtures = [clientSecret, domainToken, setupCode]
    const lines = stdout.replace(/\n$/, "").split("\n").map(parseLine)
    const result = lines.find(resultLine)
    const extraMessages = lines.filter(line => !resultLine(line)).map(line => {
      const message = field(line, "message")
      return typeof message === "string" ? fixtures.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), message) : "no message field"
    })
    const observed = `${verb} exited ${status}`
    assert.equal(lines.length, 1, `${observed}; expected exactly one stdout line; extra message fields: ${extraMessages.join("; ")}`)
    for (const [stream, output] of [["stdout", stdout], ["stderr", stderr]]) {
      assert.equal(fixtures.some(secret => output.includes(secret)), false, `${verb} must not print fixture secrets to ${stream}`)
    }
    assert.ok(result, `${observed}; stdout must be JSON with exactly these keys: ${resultKeys.join(", ")}`)
    assert.equal(status, code, `${observed} with status ${result.status}`)
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function assertNoWrites() {
  for (const [name, table] of Object.entries({ organization: OrganizationTable, user: AuthUserTable, changeRequest: ConfigChangeRequestTable, ssoConnection: SsoConnectionTable })) {
    assert.equal((await db.$primary.select({ id: table.id }).from(table).limit(1)).length, 0, `no ${name} row was written`)
  }
}

for (const verb of ["plan", "apply"] as const) {
  test(`${verb} blocks enabled SSO when the domain TXT record is absent`, async () => {
    const result = await command(verb, file(true), 1, { ...clientBindings, [domainTokenBinding]: domainToken })
    await assertNoWrites()
    assert.equal(result.status, "blocked")
    const blocker = result.blocked.map(entry => entry.why).join(" ")
    assert.ok(blocker.includes(txtName), "the blocker names the required TXT record")
    assert.ok(blocker.includes(domainTokenBinding), "the blocker names the domain token binding")
  })
}

for (const verb of ["plan", "apply"] as const) {
  test(`${verb} blocks enabled SSO without a domain token binding`, async () => {
    const result = await command(verb, file(true), 1, clientBindings)
    await assertNoWrites()
    assert.equal(result.status, "blocked")
    assert.match(result.blocked.map(entry => entry.why).join(" "), /OPENWORK_IMPORT_SSO_COMPANY_DOMAIN_TOKEN is not set/)
  })
}

test("apply rejects a missing explicitly named secret before any writes", async () => {
  const result = await command("apply", file(false, explicitSecretBinding), 1, clientBindings)
  await assertNoWrites()
  assert.equal(result.status, "invalid")
  assert.ok(result.errors.some(error => error.includes(`Missing, empty or disallowed binding: ${explicitSecretBinding}`)), "the explicit missing binding is named even when a conventional secret is supplied")
})

test("plan can preview disabled SSO without a domain token", async () => {
  const result = await command("plan", file(false), 2, clientBindings)
  await assertNoWrites()
  assert.equal(result.status, "planned")
})

test("apply installs disabled SSO without a domain token", async () => {
  const result = await command("apply", file(false), 2, clientBindings)
  assert.equal(result.status, "applied")
  assert.deepEqual(await db.$primary.select({
    status: SsoConnectionTable.status, providerId: SsoConnectionTable.providerId,
  }).from(SsoConnectionTable), [{ status: "disabled", providerId: "openwork-sso-default" }])
})

test("the next plan finds the disabled connection unchanged", async () => {
  const result = await command("plan", file(false), 0, clientBindings)
  assert.equal(result.status, "unchanged")
})
