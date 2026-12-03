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

const BASTION_SUMMARY = {
  id: "sec_bastion",
  name: "bastion-ssh",
  description: null,
  secretType: "ssh_key",
  executionBoundary: "desktop_allowed",
  targetConnectionId: null,
  targetConnectionName: null,
  targetHost: "bastion.acme.test",
  targetCommand: null,
  headerName: null,
  headerPrefix: null,
  envName: null,
  sshPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeTestKey",
  sshFingerprint: "SHA256:FakeFingerprint123",
  keyProvider: "local_hkdf_v1",
  secretVersion: 1,
  blindUseSummary: { everyone: false, teams: 1, members: 0, agents: 1 },
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
}

const BASTION_DETAIL = {
  secret: BASTION_SUMMARY,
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

function setUp(routes: Route = () => undefined, options: { interactive?: boolean; confirm?: boolean } = {}) {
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
    env: { OPENWORK_API_KEY: "den_key" },
    routes: baseRoutes,
  })
  return {
    ...cli,
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
  }
}

test("secrets add requires --file, redacts dry-run, and locks type + target + boundary", async () => {
  const keyFile = writeSecretTemp("bastion_ed25519", "-----BEGIN PRIVATE KEY-----\nfake-secret-material\n-----END PRIVATE KEY-----\n")
  const cli = setUp((call) => {
    if (call.method === "POST" && call.path === "/v1/org/secrets") {
      return { status: 201, body: BASTION_DETAIL }
    }
    return undefined
  })

  assert.equal(await cli.run("secrets", "add", "bastion-ssh", "--type", "ssh-key", "--host", "bastion.acme.test"), 1)
  assert.equal(cli.lastError().error, "usage")

  assert.equal(
    await cli.run("secrets", "add", "bastion-ssh", "--type", "ssh-key", "--host", "bastion.acme.test", "--boundary", "desktop-allowed", "--file", keyFile, "--dry-run"),
    0,
  )
  assert.equal(cli.lastJson().request.body.secretValue, "[redacted]")
  assert.equal(JSON.stringify(cli.out).includes("fake-secret-material"), false)

  assert.equal(
    await cli.run("secrets", "add", "bastion-ssh", "--type", "ssh-key", "--host", "bastion.acme.test", "--boundary", "desktop-allowed", "--teams", "Ops", "--file", keyFile),
    0,
  )
  const sent = cli.sent("POST", "/v1/org/secrets")[0]?.body as Record<string, unknown>
  assert.equal(sent.secretType, "ssh_key")
  assert.equal(sent.targetHost, "bastion.acme.test")
  assert.equal(sent.executionBoundary, "desktop_allowed")
  assert.deepEqual(sent.allowBlindUse, { everyone: false, teamIds: ["tem_ops"], memberIds: [], agentIds: [] })
})

test("secrets allow, rules, sign-ssh, rotate, show, list, and remove work end to end", async () => {
  const rotatedFile = writeSecretTemp("rotated.key", "super-secret-rotated-token")
  const cli = setUp((call) => {
    if (call.method === "GET" && call.path === "/v1/org/secrets") return { body: { secrets: [BASTION_SUMMARY] } }
    if (call.method === "GET" && call.path === "/v1/org/secrets/bastion-ssh") return { body: BASTION_DETAIL }
    if (call.method === "GET" && call.path === "/v1/org/secret-activity") return { body: { activity: [] } }
    if (call.method === "POST" && call.path === "/v1/org/secrets/bastion-ssh/blind-use") return { body: BASTION_DETAIL }
    if (call.method === "POST" && call.path === "/v1/org/secrets/bastion-ssh/blind-use/revoke") return { body: BASTION_DETAIL }
    if (call.method === "PUT" && call.path === "/v1/org/secrets/bastion-ssh/rules") return { body: BASTION_DETAIL }
    if (call.method === "DELETE" && call.path === "/v1/org/secrets/bastion-ssh/rules/team/tem_ops") return { body: BASTION_DETAIL }
    if (call.method === "PUT" && call.path === "/v1/org/secrets/bastion-ssh/value") return { body: { ...BASTION_DETAIL, secret: { ...BASTION_SUMMARY, secretVersion: 2 } } }
    if (call.method === "POST" && call.path === "/v1/org/secrets/bastion-ssh/sign-ssh") {
      return { body: { signatureBase64: "c2lnbmF0dXJl", algorithm: "ssh-ed25519", publicKey: BASTION_SUMMARY.sshPublicKey, fingerprint: BASTION_SUMMARY.sshFingerprint } }
    }
    if (call.method === "DELETE" && call.path === "/v1/org/secrets/bastion-ssh") {
      return { body: { deleted: true, id: "sec_bastion", name: "bastion-ssh" } }
    }
    return undefined
  })

  assert.equal(await cli.run("secrets", "list"), 0)
  assert.equal(cli.lastJson().secrets[0].name, "bastion-ssh")

  assert.equal(await cli.run("secrets", "show", "bastion-ssh"), 0)
  assert.equal(cli.lastJson().secret.sshFingerprint, "SHA256:FakeFingerprint123")

  assert.equal(await cli.run("secrets", "allow", "bastion-ssh", "--agent", "Deploy Bot"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets/bastion-ssh/blind-use")[0]?.body, {
    everyone: false,
    teamIds: [],
    memberIds: [],
    agentIds: ["pga_deploy"],
  })

  assert.equal(await cli.run("secrets", "rules", "bastion-ssh", "--rule", "ask", "--team", "Ops"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/secrets/bastion-ssh/rules")[0]?.body, {
    subjectKind: "team",
    subjectId: "tem_ops",
    rule: "ask",
  })

  assert.equal(await cli.run("secrets", "rules", "bastion-ssh", "--reset", "--team", "Ops"), 0)
  assert.equal(cli.sent("DELETE", "/v1/org/secrets/bastion-ssh/rules/team/tem_ops").length, 1)

  assert.equal(
    await cli.run("secrets", "sign-ssh", "bastion-ssh", "--host", "bastion.acme.test", "--challenge", "Y2hhbGxlbmdl", "--approval", "once"),
    0,
  )
  assert.equal(cli.lastJson().signatureBase64, "c2lnbmF0dXJl")

  assert.equal(await cli.run("secrets", "rotate", "bastion-ssh", "--file", rotatedFile), 0)
  assert.equal(cli.lastJson().secret.secretVersion, 2)

  assert.equal(await cli.run("secrets", "revoke", "bastion-ssh", "--teams", "Ops", "--force"), 0)
  assert.equal(await cli.run("secrets", "remove", "bastion-ssh", "--force"), 0)
})

const DB_SECRET = "pg_prod_password_do_not_leak_7741"

const PROD_DB_SUMMARY = {
  ...BASTION_SUMMARY,
  id: "sec_proddb",
  name: "prod-db",
  secretType: "cli_env",
  targetHost: null,
  targetCommand: "psql",
  envName: "PGPASSWORD",
  loginUsername: null,
  sshPublicKey: null,
  sshFingerprint: null,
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

test("secrets add infers a command-line secret or a website login and makes it usable on people's computers", async () => {
  const valueFile = writeSecretTemp("value.txt", `${DB_SECRET}\n`)
  const cli = setUp((call) => {
    if (call.method === "POST" && call.path === "/v1/org/secrets") {
      return { status: 201, body: { secret: PROD_DB_SUMMARY, blindUse: { everyone: false, teams: [], principals: [] }, rules: [] } }
    }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("secrets", "add", "prod-db", "--file", valueFile), 1)
  assert.match(cli.err.at(-1) ?? "", /--command <binary> for a command-line secret, or --site <host> --username <name> for a website login/)

  assert.equal(await cli.run("secrets", "add", "prod-db", "--command", "psql", "--env-var", "PGPASSWORD", "--file", valueFile, "--members", "sam@acme.test"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets")[0]?.body, {
    name: "prod-db",
    secretType: "cli_env",
    executionBoundary: "desktop_allowed",
    targetCommand: "psql",
    envName: "PGPASSWORD",
    allowBlindUse: { everyone: false, teamIds: [], memberIds: ["member_2"], agentIds: [] },
    secretValue: DB_SECRET,
  })
  assert.match(cli.out.at(-1) ?? "", /Stored prod-db, a command-line secret for psql as \$PGPASSWORD\./)
  assert.match(cli.out.at(-1) ?? "", /Usable on: people's computers\./)
  assert.match(cli.out.at(-1) ?? "", /Who can use it: 1 person\./)
  assert.equal(JSON.stringify(cli.out).includes(DB_SECRET), false)

  assert.equal(await cli.run("secrets", "add", "crm-login", "--site", "crm.acme.test", "--file", valueFile), 1)
  assert.match(cli.err.at(-1) ?? "", /needs --site <host> and --username <name>/)

  assert.equal(await cli.run("secrets", "add", "crm-login", "--site", "crm.acme.test", "--username", "marketing@acme.test", "--file", valueFile, "--rule", "ask", "--teams", "Ops"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/secrets")[1]?.body, {
    name: "crm-login",
    secretType: "web_login",
    executionBoundary: "desktop_allowed",
    targetHost: "crm.acme.test",
    loginUsername: "marketing@acme.test",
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
  assert.match(cli.out.at(-1) ?? "", /prod-db\s+command-line secret\s+psql as \$PGPASSWORD\s+people's computers\s+1 person\s+2026-12-01 15:30/)

  assert.equal(await cli.run("secrets", "show", "prod-db"), 0)
  const shown = cli.out.at(-1) ?? ""
  assert.match(shown, /Who can use it: sam@acme\.test\n/)
  assert.match(shown, /Approval:\s+everyone: ask each time/)
  assert.match(shown, /Recent activity:/)
  assert.match(shown, /sam@acme\.test\s+cli\s+psql\s+used, approved once/)
  assert.match(shown, /sam@acme\.test\s+cli\s+pg_dump\s+wrong command or site/)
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
  assert.match(cli.out.at(-1) ?? "", /prod-db\s+command-line secret\s+psql as \$PGPASSWORD\s+people's computers\s+ask each time\s+never/)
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
