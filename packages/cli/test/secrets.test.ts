import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { DETAILS, harness, type Route } from "./harness.ts"

const DEPLOY_AGENT = {
  agent: { id: "pga_deploy", name: "Deploy Bot", state: "active", pausedAt: null },
  revision: { brief: "Deploy releases.", toolPolicy: { connections: {}, tools: {} } },
  role: "owner",
  owner: { memberId: "om_dana", name: "Dana Reyes" },
  routines: [],
  spend: { monthMicros: 0, budgetMicros: null, overBudget: false },
}

const VAULT_SUMMARY = {
  id: "sec_vault",
  name: "vault-staging",
  description: null,
  secretType: "http_header",
  executionBoundary: "cloud_only",
  targetHost: "vault.acme.test",
  targetCommand: null,
  headerName: "Authorization",
  headerPrefix: "Bearer ",
  envName: null,
  loginUsername: null,
  keyProvider: "local_hkdf_v1",
  secretVersion: 1,
  lastUsedAt: null,
  blindUseSummary: { everyone: false, teams: 1, members: 0, agents: 1 },
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
}

const VAULT_DETAIL = {
  secret: VAULT_SUMMARY,
  blindUse: {
    everyone: false,
    teams: [{ teamId: "tem_ops", name: "Ops", members: 2, grantedAt: "2026-12-01T12:00:00.000Z", grantedByMemberId: "om_dana" }],
    principals: [{ memberId: "om_agent", kind: "agent", name: "Deploy Bot", email: null, agentId: "pga_deploy", grantedAt: "2026-12-01T12:00:00.000Z", grantedByMemberId: "om_dana" }],
  },
  rules: [{ id: "secr_1", subjectKind: "team", subjectId: "tem_ops", rule: "ask", updatedAt: "2026-12-01T12:00:00.000Z" }],
}

function writeSecretTemp(name: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "openwork-cli-secrets-"))
  const path = join(dir, name)
  writeFileSync(path, contents)
  return path
}

function setUp(routes: Route = () => undefined, options: { interactive?: boolean; confirm?: boolean; piped?: string; hidden?: string } = {}) {
  const baseRoutes: Route = (call) =>
    routes(call) ??
    (call.path === "/v1/org" && call.method === "GET"
      ? { body: { ...DETAILS, teams: [{ id: "tem_ops", name: "Ops", memberIds: ["member_1", "member_2"] }] } }
      : call.path === "/v1/personal-agents" && call.method === "GET"
        ? { body: { items: [DEPLOY_AGENT] } }
        : call.path === "/v1/org/personal-agents" && call.method === "GET"
          ? { body: { items: [{ id: "pga_deploy", name: "Deploy Bot", state: "active" }] } }
          : call.path === "/v1/mcp-connections" && call.query === "?scope=manageable" && call.method === "GET"
            ? { body: { connections: [{ id: "emc_linear", name: "Linear", url: "https://mcp.linear.test/mcp", authType: "none", credentialMode: "shared", connected: true, access: { orgWide: true, teamIds: [], memberIds: [] } }] } }
            : undefined)

  const cli = harness({
    interactive: options.interactive,
    confirm: options.confirm,
    piped: options.piped,
    hidden: options.hidden,
    env: { OPENWORK_API_KEY: "den_key" },
    routes: baseRoutes,
  })
  return {
    ...cli,
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
  }
}

const API_KEY_SECRET = "vault_st_live_top_secret_value_998877"

const missing = { status: 404, body: { error: "secret_not_found", message: "Secret not found in this organization." } }

test("secrets set stores an API key you type, pipe or keep in a file, and never echoes it", async () => {
  const routes = (call: { method: string; path: string }) => {
    if (call.method === "GET" && call.path === "/v1/org/secrets/vault-staging") return missing
    if (call.method === "POST" && call.path === "/v1/org/secrets") return { status: 201, body: VAULT_DETAIL }
    return undefined
  }
  const typed = setUp(routes, { interactive: true, hidden: API_KEY_SECRET })
  assert.equal(await typed.run("secrets", "set", "vault-staging"), 1)
  assert.match(typed.err.at(-1) ?? "", /No secret named vault-staging yet\. Say what it is for: --api <host> for an API key, --login <host> --username <name> for a website login, or --program <binary> --env <NAME> for a program's key\./)

  assert.equal(await typed.run("secrets", "set", "vault-staging", "--api", "vault.acme.test", "--program", "curl"), 1)
  assert.match(typed.err.at(-1) ?? "", /Pass only one of --api, --program/)

  assert.equal(await typed.run("secrets", "set", "vault-staging", "--api", "vault.acme.test", "--dry-run"), 0)
  assert.match(typed.out.at(-1) ?? "", /Would store vault-staging \(API key\)/)
  assert.equal(typed.sent("POST", "/v1/org/secrets").length, 0)

  assert.equal(await typed.run("secrets", "set", "vault-staging", "--api", "vault.acme.test", "--header", "X-Vault-Token", "--prefix", "", "--teams", "Ops"), 0)
  assert.ok(typed.err.includes("API key for vault.acme.test (hidden): "), "the value is asked for without being shown")
  assert.deepEqual(typed.sent("POST", "/v1/org/secrets")[0]?.body, {
    name: "vault-staging",
    secretType: "http_header",
    targetHost: "vault.acme.test",
    headerName: "X-Vault-Token",
    headerPrefix: "",
    allowBlindUse: { everyone: false, teamIds: ["tem_ops"], memberIds: [], agentIds: [] },
    secretValue: API_KEY_SECRET,
  })
  assert.match(typed.out.at(-1) ?? "", /Stored vault-staging: API key for requests to vault\.acme\.test\. The value is never shown again\./)
  assert.match(typed.out.at(-1) ?? "", /Try it: openwork secrets request vault-staging GET https:\/\/vault\.acme\.test\//)
  assert.equal(JSON.stringify([typed.out, typed.err]).includes(API_KEY_SECRET), false)

  const piped = setUp(routes, { piped: `${API_KEY_SECRET}\n` })
  assert.equal(await piped.run("secrets", "set", "vault-staging", "--api", "vault.acme.test"), 0)
  assert.equal((piped.sent("POST", "/v1/org/secrets")[0]?.body as { secretValue: string }).secretValue, API_KEY_SECRET)

  const fromFile = setUp(routes)
  assert.equal(await fromFile.run("secrets", "set", "vault-staging", "--api", "vault.acme.test", "--file", writeSecretTemp("vault.key", `${API_KEY_SECRET}\n`)), 0)
  assert.equal((fromFile.sent("POST", "/v1/org/secrets")[0]?.body as { secretValue: string }).secretValue, API_KEY_SECRET)

  const nobody = setUp(routes)
  assert.equal(await nobody.run("secrets", "set", "vault-staging", "--api", "vault.acme.test"), 1)
  assert.match(nobody.lastError().message, /Pipe the value in, or pass --file/)

  const tooShort = setUp(routes, { piped: "abc" })
  assert.equal(await tooShort.run("secrets", "set", "vault-staging", "--api", "vault.acme.test"), 1)
  assert.equal(tooShort.sent("POST", "/v1/org/secrets").length, 0)
})

test("secrets set replaces the value of a secret that exists, and never changes what it is for", async () => {
  const cli = setUp((call) => {
    if (call.method === "GET" && call.path === "/v1/org/secrets/vault-staging") return { body: VAULT_DETAIL }
    if (call.method === "PUT" && call.path === "/v1/org/secrets/sec_vault/value") return { body: { ...VAULT_DETAIL, secret: { ...VAULT_SUMMARY, secretVersion: 2 } } }
    return undefined
  }, { interactive: true, hidden: "a-new-key-value-112233" })

  assert.equal(await cli.run("secrets", "set", "vault-staging", "--api", "other.acme.test"), 1)
  assert.match(cli.err.at(-1) ?? "", /vault-staging already exists: API key for requests to vault\.acme\.test\. Leave out --api, --login and --program to replace its value/)
  assert.equal(cli.sent("PUT", "/v1/org/secrets/sec_vault/value").length, 0)

  assert.equal(await cli.run("secrets", "set", "vault-staging"), 0)
  assert.ok(cli.err.includes("New value for vault-staging (hidden): "))
  assert.deepEqual(cli.sent("PUT", "/v1/org/secrets/sec_vault/value")[0]?.body, { secretValue: "a-new-key-value-112233" })
  assert.equal(cli.out.at(-1), "Replaced the value of vault-staging. It is still for requests to vault.acme.test.")
})

test("agents secrets gives an agent a secret to use on its own, lists what it has, and takes it away", async () => {
  const cli = setUp((call) => {
    if (call.method === "POST" && call.path === "/v1/org/secrets/vault-staging/blind-use") return { body: VAULT_DETAIL }
    if (call.method === "PUT" && call.path === "/v1/org/secrets/vault-staging/rules") return { body: VAULT_DETAIL }
    if (call.method === "POST" && call.path === "/v1/org/secrets/vault-staging/blind-use/revoke") return { body: VAULT_DETAIL }
    if (call.method === "DELETE" && call.path === "/v1/org/secrets/vault-staging/rules/agent/pga_deploy") return { body: VAULT_DETAIL }
    if (call.method === "GET" && call.path === "/v1/org/secrets") return { body: { secrets: [VAULT_SUMMARY, { ...VAULT_SUMMARY, id: "sec_other", name: "other-key", blindUseSummary: { everyone: false, teams: 1, members: 0, agents: 0 } }] } }
    if (call.method === "GET" && call.path === "/v1/org/secrets/sec_vault") return { body: { ...VAULT_DETAIL, rules: [{ id: "secr_2", subjectKind: "agent", subjectId: "pga_deploy", rule: "allow", updatedAt: "2026-12-01T12:00:00.000Z" }] } }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("agents", "secrets", "add", "Deploy Bot", "vault-staging"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets/vault-staging/blind-use")[0]?.body, { agentIds: ["pga_deploy"] })
  assert.deepEqual(cli.sent("PUT", "/v1/org/secrets/vault-staging/rules")[0]?.body, { subjectKind: "agent", subjectId: "pga_deploy", rule: "allow" })
  assert.match(cli.out.at(-1) ?? "", /Deploy Bot can use vault-staging for requests to vault\.acme\.test, on its own\./)
  assert.match(cli.out.at(-1) ?? "", /It never sees the value\./)

  assert.equal(await cli.run("agents", "secrets", "add", "Deploy Bot", "vault-staging", "--rule", "ask"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/secrets/vault-staging/rules")[1]?.body, { subjectKind: "agent", subjectId: "pga_deploy", rule: "ask" })
  assert.match(cli.out.at(-1) ?? "", /after a person approves\./)

  assert.equal(await cli.run("agents", "secrets", "list", "Deploy Bot"), 0)
  assert.match(cli.out.at(-1) ?? "", /NAME\s+KIND\s+USED FOR\s+ON ITS OWN\s+LAST USED/)
  assert.match(cli.out.at(-1) ?? "", /vault-staging\s+API key\s+requests to vault\.acme\.test\s+yes\s+never/)
  assert.equal((cli.out.at(-1) ?? "").includes("other-key"), false)

  assert.equal(await cli.run("agents", "secrets", "remove", "Deploy Bot", "vault-staging"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets/vault-staging/blind-use/revoke")[0]?.body, { agentIds: ["pga_deploy"] })
  assert.equal(cli.sent("DELETE", "/v1/org/secrets/vault-staging/rules/agent/pga_deploy").length, 1)
  assert.equal(cli.out.at(-1), "Deploy Bot can no longer use vault-staging.")

  assert.equal(await cli.run("agents", "secrets", "share", "Deploy Bot", "vault-staging"), 1)
  assert.equal(await cli.run("agents", "secrets", "add", "Deploy Bot"), 1)
})

test("secrets allow, rules, show, list and remove work end to end", async () => {
  const cli = setUp((call) => {
    if (call.method === "GET" && call.path === "/v1/org/secrets") return { body: { secrets: [VAULT_SUMMARY] } }
    if (call.method === "GET" && call.path === "/v1/org/secrets/vault-staging") return { body: VAULT_DETAIL }
    if (call.method === "GET" && call.path === "/v1/org/secret-activity") return { body: { activity: [] } }
    if (call.method === "POST" && call.path === "/v1/org/secrets/vault-staging/blind-use") return { body: VAULT_DETAIL }
    if (call.method === "POST" && call.path === "/v1/org/secrets/vault-staging/blind-use/revoke") return { body: VAULT_DETAIL }
    if (call.method === "PUT" && call.path === "/v1/org/secrets/vault-staging/rules") return { body: VAULT_DETAIL }
    if (call.method === "DELETE" && call.path === "/v1/org/secrets/vault-staging/rules/team/tem_ops") return { body: VAULT_DETAIL }
    if (call.method === "PUT" && call.path === "/v1/org/secrets/vault-staging/value") return { body: { ...VAULT_DETAIL, secret: { ...VAULT_SUMMARY, secretVersion: 2 } } }
    if (call.method === "DELETE" && call.path === "/v1/org/secrets/vault-staging") return { body: { deleted: true, id: "sec_vault", name: "vault-staging" } }
    return undefined
  })

  assert.equal(await cli.run("secrets", "list"), 0)
  assert.equal(cli.lastJson().secrets[0].name, "vault-staging")

  assert.equal(await cli.run("secrets", "show", "vault-staging"), 0)
  assert.equal(cli.lastJson().secret.targetHost, "vault.acme.test")

  assert.equal(await cli.run("secrets", "allow", "vault-staging", "--agent", "Deploy Bot"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets/vault-staging/blind-use")[0]?.body, { everyone: false, teamIds: [], memberIds: [], agentIds: ["pga_deploy"] })

  assert.equal(await cli.run("secrets", "rules", "vault-staging", "--rule", "ask", "--team", "Ops"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/secrets/vault-staging/rules")[0]?.body, { subjectKind: "team", subjectId: "tem_ops", rule: "ask" })

  assert.equal(await cli.run("secrets", "rules", "vault-staging", "--reset", "--team", "Ops"), 0)
  assert.equal(cli.sent("DELETE", "/v1/org/secrets/vault-staging/rules/team/tem_ops").length, 1)

  assert.equal(await cli.run("secrets", "sign-ssh", "vault-staging"), 1)

  assert.equal(await cli.run("secrets", "rotate", "vault-staging"), 1)
  assert.equal(await cli.run("secrets", "add", "vault-staging"), 1)

  assert.equal(await cli.run("secrets", "revoke", "vault-staging", "--teams", "Ops", "--force"), 0)
  assert.equal(await cli.run("secrets", "remove", "vault-staging", "--force"), 0)
})

function requestSetUp(options: { rule: "allow" | "ask"; interactive?: boolean; confirm?: boolean; env?: Record<string, string>; status?: number }) {
  return harness({
    interactive: options.interactive ?? true,
    confirm: options.confirm,
    env: options.env ?? { OPENWORK_API_TOKEN: "session-token" },
    routes: (call) => {
      if (call.method === "GET" && call.path === "/v1/org/my-secrets") {
        return {
          body: {
            secrets: [{
              secret: { id: "sec_vault", name: "vault-staging", description: null, secretType: "http_header", executionBoundary: "cloud_only", targetHost: "vault.acme.test", targetCommand: null, headerName: "Authorization", envName: null, loginUsername: null },
              access: { effectiveRule: options.rule, myRule: null, organizationRule: null, canChooseAlways: true },
              lastUsedAt: null,
            }],
          },
        }
      }
      if (call.method === "POST" && call.path === "/v1/org/secrets/vault-staging/http-request") {
        const body = call.body as { approval?: string }
        if (options.rule === "ask" && !body.approval) return { status: 403, body: { error: "approval_required", message: "Using this API key needs the person's approval, once or always." } }
        return { body: { status: options.status ?? 200, headers: { "content-type": "application/json" }, body: '{"secrets":[{"name":"db","token":"[secret]"}]}', truncated: false } }
      }
      return undefined
    },
  })
}

test("secrets request sends a request with an API key that stays in OpenWork Cloud", async () => {
  const cli = requestSetUp({ rule: "allow" })
  assert.equal(await cli.run("secrets", "request", "vault-staging", "post", "https://vault.acme.test/api/v3/secrets", "--data", '{"env":"staging"}', "--header", "X-Request-Id: 42"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets/vault-staging/http-request")[0]?.body, {
    url: "https://vault.acme.test/api/v3/secrets",
    method: "POST",
    client: "cli",
    headers: { "X-Request-Id": "42", "Content-Type": "application/json" },
    body: '{"env":"staging"}',
  })
  assert.deepEqual(cli.out, ['{"secrets":[{"name":"db","token":"[secret]"}]}'])
  assert.deepEqual(cli.err, ["HTTP 200"])

  const failed = requestSetUp({ rule: "allow", status: 404 })
  assert.equal(await failed.run("secrets", "request", "vault-staging", "GET", "https://vault.acme.test/missing"), 1)
  assert.deepEqual(failed.err, ["HTTP 404"])

  for (const bad of [
    ["secrets", "request", "vault-staging", "GET"],
    ["secrets", "request", "vault-staging", "FETCH", "https://vault.acme.test/"],
    ["secrets", "request", "vault-staging", "GET", "https://vault.acme.test/", "--data", "x"],
    ["secrets", "request", "vault-staging", "POST", "https://vault.acme.test/", "--header", "no-colon"],
  ]) {
    const usage = requestSetUp({ rule: "allow" })
    assert.equal(await usage.run(...bad), 1, bad.join(" "))
    assert.equal(usage.sent("POST", "/v1/org/secrets/vault-staging/http-request").length, 0)
  }
})

test("secrets request asks the person at the terminal; an agent's shell or an API key cannot answer", async () => {
  const approved = requestSetUp({ rule: "ask", confirm: true })
  assert.equal(await approved.run("secrets", "request", "vault-staging", "GET", "https://vault.acme.test/api"), 0)
  assert.deepEqual(approved.sent("POST", "/v1/org/secrets/vault-staging/http-request").map((call) => (call.body as { approval?: string }).approval), ["once"])

  const declined = requestSetUp({ rule: "ask", confirm: false })
  assert.equal(await declined.run("secrets", "request", "vault-staging", "GET", "https://vault.acme.test/api"), 1)
  assert.equal(declined.sent("POST", "/v1/org/secrets/vault-staging/http-request").length, 0)

  const nobody = requestSetUp({ rule: "ask", interactive: false })
  assert.equal(await nobody.run("secrets", "request", "vault-staging", "GET", "https://vault.acme.test/api"), 1)
  assert.equal(JSON.parse(nobody.err.at(-1) ?? "null").error, "approval_required")
  assert.equal((nobody.sent("POST", "/v1/org/secrets/vault-staging/http-request")[0]?.body as { approval?: string }).approval, undefined)

  const machine = requestSetUp({ rule: "allow", interactive: false, env: { OPENWORK_API_KEY: "den_key" } })
  assert.equal(await machine.run("secrets", "request", "vault-staging", "GET", "https://vault.acme.test/api"), 0)
  assert.equal(JSON.parse(machine.out.at(-1) ?? "null").status, 200)
  assert.equal(machine.sent("GET", "/v1/org/my-secrets").length, 0)
})

const DB_SECRET = "pg_prod_password_do_not_leak_7741"

const PROD_DB_SUMMARY = {
  ...VAULT_SUMMARY,
  executionBoundary: "desktop_allowed",
  headerName: null,
  headerPrefix: null,
  id: "sec_proddb",
  name: "prod-db",
  secretType: "cli_env",
  targetHost: null,
  targetCommand: "psql",
  envName: "PGPASSWORD",
  loginUsername: null,
  lastUsedAt: "2026-12-01T15:30:00.000Z",
  blindUseSummary: { everyone: false, teams: 0, members: 1, agents: 0 },
}

const USABLE_PROD_DB = {
  id: "sec_proddb",
  name: "prod-db",
  description: null,
  secretType: "cli_env",
  executionBoundary: "desktop_allowed",
  targetHost: null,
  targetCommand: "psql",
  envName: "PGPASSWORD",
  loginUsername: null,
}

const ACTIVITY = [
  {
    id: "secu_1",
    at: "2026-12-01T15:30:00.000Z",
    secretId: "sec_proddb",
    secretName: "prod-db",
    secretType: "cli_env",
    member: { id: "member_2", name: "Sam", email: "sam@acme.test" },
    agent: null,
    surface: "cli",
    target: "psql",
    outcome: "released",
    approval: "once",
  },
  {
    id: "secu_2",
    at: "2026-12-01T15:29:00.000Z",
    secretId: "sec_proddb",
    secretName: "prod-db",
    secretType: "cli_env",
    member: { id: "member_2", name: "Sam", email: "sam@acme.test" },
    agent: null,
    surface: "cli",
    target: "pg_dump",
    outcome: "wrong_target",
    approval: null,
  },
]

test("secrets set stores a program's key or a website login, usable on people's computers", async () => {
  const valueFile = writeSecretTemp("value.txt", `${DB_SECRET}\n`)
  const cli = setUp((call) => {
    if (call.method === "GET" && (call.path === "/v1/org/secrets/prod-db" || call.path === "/v1/org/secrets/crm-login")) return missing
    if (call.method === "POST" && call.path === "/v1/org/secrets") {
      return { status: 201, body: { secret: PROD_DB_SUMMARY, blindUse: { everyone: false, teams: [], principals: [] }, rules: [] } }
    }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("secrets", "set", "prod-db", "--program", "psql", "--file", valueFile), 1)
  assert.match(cli.err.at(-1) ?? "", /needs --env <NAME>/)

  assert.equal(await cli.run("secrets", "set", "prod-db", "--program", "psql", "--env", "PGPASSWORD", "--file", valueFile, "--members", "sam@acme.test"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets")[0]?.body, {
    name: "prod-db",
    secretType: "cli_env",
    targetCommand: "psql",
    envName: "PGPASSWORD",
    executionBoundary: "desktop_allowed",
    allowBlindUse: { everyone: false, teamIds: [], memberIds: ["member_2"], agentIds: [] },
    secretValue: DB_SECRET,
  })
  assert.match(cli.out.at(-1) ?? "", /Stored prod-db: program key for psql as \$PGPASSWORD\./)
  assert.match(cli.out.at(-1) ?? "", /Who can use it: 1 person\./)
  assert.match(cli.out.at(-1) ?? "", /Try it: openwork secrets run prod-db -- psql <arguments>/)
  assert.equal(JSON.stringify(cli.out).includes(DB_SECRET), false)

  assert.equal(await cli.run("secrets", "set", "crm-login", "--login", "crm.acme.test", "--file", valueFile), 1)
  assert.match(cli.err.at(-1) ?? "", /needs --username <name>/)

  assert.equal(await cli.run("secrets", "set", "crm-login", "--login", "crm.acme.test", "--username", "marketing@acme.test", "--file", valueFile, "--rule", "ask", "--teams", "Ops"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets")[1]?.body, {
    name: "crm-login",
    secretType: "web_login",
    targetHost: "crm.acme.test",
    loginUsername: "marketing@acme.test",
    executionBoundary: "desktop_allowed",
    allowBlindUse: { everyone: false, teamIds: ["tem_ops"], memberIds: [], agentIds: [] },
    defaultRule: "ask",
    secretValue: DB_SECRET,
  })
})

test("secrets list, show and activity tell an admin what each secret is for, who can use it and what happened", async () => {
  const cli = setUp((call) => {
    if (call.method === "GET" && call.path === "/v1/org/secrets") return { body: { secrets: [PROD_DB_SUMMARY] } }
    if (call.method === "GET" && call.path === "/v1/org/secrets/prod-db") {
      return {
        body: {
          secret: PROD_DB_SUMMARY,
          blindUse: { everyone: false, teams: [], principals: [{ memberId: "member_2", kind: "member", name: "Sam", email: "sam@acme.test", agentId: null }] },
          rules: [{ id: "secr_1", subjectKind: "organization", subjectId: "everyone", rule: "ask", updatedAt: "2026-12-01T12:00:00.000Z" }],
        },
      }
    }
    if (call.method === "GET" && call.path === "/v1/org/secret-activity") return { body: { activity: ACTIVITY } }
    if (call.method === "GET" && call.path === "/v1/org/my-secrets/activity") return { body: { activity: [ACTIVITY[0]] } }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("secrets", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /NAME\s+KIND\s+USED FOR\s+WHERE\s+WHO CAN USE IT\s+LAST USED/)
  assert.match(cli.out.at(-1) ?? "", /prod-db\s+program key\s+psql as \$PGPASSWORD\s+people's computers\s+1 person\s+2026-12-01 15:30/)

  assert.equal(await cli.run("secrets", "show", "prod-db"), 0)
  const shown = cli.out.at(-1) ?? ""
  assert.match(shown, /Who can use it: sam@acme\.test\n/)
  assert.match(shown, /Approval:\s+everyone: ask each time/)
  assert.match(shown, /Recent activity:/)
  assert.match(shown, /sam@acme\.test\s+cli\s+psql\s+used, approved once/)
  assert.match(shown, /sam@acme\.test\s+cli\s+pg_dump\s+wrong destination/)
  assert.equal(cli.sent("GET", "/v1/org/secret-activity")[0]?.query, "?secret=sec_proddb&limit=5")

  assert.equal(await cli.run("secrets", "activity", "prod-db", "--members", "sam@acme.test", "--limit", "20"), 0)
  assert.equal(cli.sent("GET", "/v1/org/secret-activity")[1]?.query, "?secret=prod-db&limit=20&memberId=member_2")

  assert.equal(await cli.run("secrets", "activity", "--mine"), 0)
  assert.equal(cli.sent("GET", "/v1/org/my-secrets/activity").length, 1)
  assert.match(cli.out.at(-1) ?? "", /used, approved once/)
})

test("secrets mine and my-rule let a person see what is shared with them and choose when they are asked", async () => {
  let rule: string | null = null
  const entry = () => ({
    secret: USABLE_PROD_DB,
    access: { effectiveRule: rule ?? "ask", myRule: rule, organizationRule: null, canChooseAlways: true },
    lastUsedAt: null,
  })
  const cli = setUp((call) => {
    if (call.method === "GET" && call.path === "/v1/org/my-secrets") return { body: { secrets: [entry()] } }
    if (call.method === "PUT" && call.path === "/v1/org/my-secrets/prod-db/rule") {
      const wanted = (call.body as { rule: string }).rule
      rule = wanted === "default" ? null : wanted
      return { body: entry() }
    }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("secrets", "mine"), 0)
  assert.match(cli.out.at(-1) ?? "", /prod-db\s+program key\s+psql as \$PGPASSWORD\s+people's computers\s+ask each time\s+never/)
  assert.match(cli.out.at(-1) ?? "", /openwork secrets run prod-db -- psql <arguments>/)

  assert.equal(await cli.run("secrets", "my-rule", "prod-db", "--rule", "always"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/my-secrets/prod-db/rule")[0]?.body, { rule: "allow" })
  assert.equal(cli.out.at(-1), "When you use prod-db: always (your choice).")

  assert.equal(await cli.run("secrets", "my-rule", "prod-db", "--rule", "never"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/my-secrets/prod-db/rule")[1]?.body, { rule: "block" })

  assert.equal(await cli.run("secrets", "my-rule", "prod-db", "--reset"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/my-secrets/prod-db/rule")[2]?.body, { rule: "default" })
  assert.equal(cli.out.at(-1), "When you use prod-db: ask each time.")

  assert.equal(await cli.run("secrets", "my-rule", "prod-db", "--rule", "sometimes"), 1)
})

function runSetUp(options: { decision: "allow" | "ask"; interactive?: boolean; confirm?: boolean; env?: Record<string, string>; printed?: string[] }) {
  const cli = harness({
    interactive: options.interactive ?? true,
    confirm: options.confirm,
    env: options.env ?? { OPENWORK_API_TOKEN: "session-token" },
    routes: (call) => {
      if (call.method === "POST" && call.path === "/v1/org/my-secrets/prod-db/use") {
        const body = call.body as { preflight?: boolean; approval?: string }
        if (body.preflight) return { body: { secret: USABLE_PROD_DB, decision: options.decision, canChooseAlways: true, release: null } }
        if (options.decision === "ask" && !body.approval) return { status: 403, body: { error: "approval_required", message: "Using this secret needs the person's approval, once or always." } }
        return { body: { secret: USABLE_PROD_DB, decision: options.decision, canChooseAlways: true, release: { kind: "cli_env", envName: "PGPASSWORD", value: DB_SECRET } } }
      }
      return undefined
    },
    exec: () => ({ code: 3, stdout: options.printed ?? ["rows: 2\n"], stderr: [`warning: password ${DB_SECRET} is weak\n`] }),
  })
  return cli
}

test("secrets run gives the value to the locked command only, and never prints it", async () => {
  const half = Math.floor(DB_SECRET.length / 2)
  const cli = runSetUp({
    decision: "allow",
    printed: ["connecting with ", DB_SECRET.slice(0, half), `${DB_SECRET.slice(half)}\n`, `base64 ${Buffer.from(DB_SECRET).toString("base64")}\n`, "rows: 2\n"],
  })

  assert.equal(await cli.run("secrets", "run", "prod-db", "--", "/opt/homebrew/bin/psql", "-h", "db.acme.test", "-c", "select 1"), 3)
  assert.deepEqual(cli.started.map((entry) => [entry.program, entry.args]), [["/opt/homebrew/bin/psql", ["-h", "db.acme.test", "-c", "select 1"]]])
  assert.equal(cli.started[0]?.env.PGPASSWORD, DB_SECRET)
  const uses = cli.sent("POST", "/v1/org/my-secrets/prod-db/use").map((call) => call.body)
  assert.deepEqual(uses, [
    { use: { kind: "cli_env", command: "psql" }, client: "cli", preflight: true },
    { use: { kind: "cli_env", command: "psql" }, client: "cli" },
  ])
  assert.deepEqual(cli.out, ["connecting with [secret]\nbase64 [secret]\nrows: 2\n"])
  assert.deepEqual(cli.err, ["warning: password [secret] is weak\n"])
})

test("secrets run asks the person at the terminal, and refuses when no one is there or an API key is used", async () => {
  const approved = runSetUp({ decision: "ask", confirm: true })
  assert.equal(await approved.run("secrets", "run", "prod-db", "--", "psql"), 3)
  assert.deepEqual(approved.sent("POST", "/v1/org/my-secrets/prod-db/use")[1]?.body, { use: { kind: "cli_env", command: "psql" }, client: "cli", approval: "once" })

  const declined = runSetUp({ decision: "ask", confirm: false })
  assert.equal(await declined.run("secrets", "run", "prod-db", "--", "psql"), 1)
  assert.equal(declined.started.length, 0)
  assert.equal(declined.sent("POST", "/v1/org/my-secrets/prod-db/use").length, 1)

  const nobody = runSetUp({ decision: "ask", interactive: false })
  assert.equal(await nobody.run("secrets", "run", "prod-db", "--", "psql"), 1)
  assert.equal(JSON.parse(nobody.err.at(-1) ?? "null").error, "approval_required")
  assert.equal(nobody.started.length, 0)

  const machine = runSetUp({ decision: "allow", env: { OPENWORK_API_KEY: "den_key" } })
  assert.equal(await machine.run("secrets", "run", "prod-db", "--", "psql"), 1)
  assert.match(machine.err.at(-1) ?? "", /never to an API key/)
  assert.equal(machine.sent("POST", "/v1/org/my-secrets/prod-db/use").length, 0)

  const dry = runSetUp({ decision: "allow" })
  assert.equal(await dry.run("secrets", "run", "prod-db", "--dry-run", "--", "psql", "-c", "select 1"), 0)
  assert.equal(dry.started.length, 0)
  assert.equal(dry.sent("POST", "/v1/org/my-secrets/prod-db/use").length, 1)

  const missing = runSetUp({ decision: "allow" })
  assert.equal(await missing.run("secrets", "run", "prod-db"), 1)
})
