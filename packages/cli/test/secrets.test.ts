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
