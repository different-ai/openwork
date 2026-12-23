import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { deflateRawSync } from "node:zlib"
import { harness, type Call, type Reply, type Route } from "./harness.ts"

const BLOB = { format: "openwork.config-blob", formatVersion: 1, scope: ["connectors.mcp", "members.teams"], areas: {}, omitted: [{ area: "settings.audit", reason: "missing_permission" }] }
const PLAN = {
  planHash: "sha256:preview",
  mode: "merge",
  summary: { create: 1, update: 1, rename: 0, delete: 0, unchanged: 3, untouched: 0, skip: 0, blocking: 0 },
  areas: [{
    area: "connectors.mcp",
    label: "Connectors",
    items: [
      { ref: "a", op: "create", blob: { name: "Docs" }, flags: [], fields: [{ path: "url", to: "https://docs.test" }] },
      { ref: "b", op: "update", blob: { name: "Linear" }, flags: [], fields: [{ path: "url", from: "https://a.test", to: "https://b.test" }, { path: "teams", added: ["Platform"], removed: ["Sales"] }] },
      { ref: "c", op: "unchanged", blob: { name: "Notion" }, flags: [], fields: [] },
    ],
  }],
  issues: [{ level: "warning", message: "Workbot's model is left as it is." }],
}
const STORED_PLAN = { ...PLAN, planHash: "sha256:stored" }
const BLOCKED_PLAN = {
  ...STORED_PLAN,
  summary: { ...PLAN.summary, blocking: 1 },
  areas: [{ area: "connectors.mcp", label: "Connectors", items: [{ ref: "d", op: "create", blob: { name: "Jira" }, flags: ["needs_input"], reasons: ["Enter the API key."], fields: [] }] }],
}
const UNCHANGED_PLAN = { ...PLAN, summary: { ...PLAN.summary, create: 0, update: 0 }, areas: [], issues: [] }
const REPORT = { status: "applied", counts: { applied: 2, noop: 3, failed: 0, not_reached: 0, skipped: 0 }, failure: null, warnings: [] }
const FAILED_REPORT = {
  status: "failed",
  counts: { applied: 1, noop: 3, failed: 1, not_reached: 0, skipped: 0 },
  failure: { area: "connectors.mcp", ref: "b", name: "Linear", failure: { code: "conflict", message: "The address is already used." } },
  warnings: [],
}

type Setup = { preview?: unknown; stored?: unknown; applyEndsAs?: string; report?: unknown; refuseApply?: Reply; alreadyInReview?: boolean }

function configApi(setup: Setup = {}): Route {
  const upcoming = setup.alreadyInReview ? [] : ["analyzing", "needs_review"]
  let status = setup.alreadyInReview ? "needs_review" : "uploaded"
  const request = () => ({ changeRequest: { id: "ccr_1", status, title: "Rotate", mode: "merge", planHash: null, summary: PLAN.summary, errors: [], approvals: [], createdAt: "2026-11-24T00:00:00.000Z" } })
  return (call: Call) => {
    if (!call.path.startsWith("/v1/config-blobs")) return undefined
    const path = call.path.slice("/v1/config-blobs".length)
    if (path === "/export") return { body: BLOB }
    if (path === "/change-requests" && call.method === "POST" && call.query === "?dryRun=true") return { body: { dryRun: true, plan: setup.preview === undefined ? PLAN : setup.preview, errors: setup.preview === null ? ["Unknown area: connectors.nope"] : [] } }
    if (path === "/change-requests" && call.method === "POST") return { status: 202, body: request() }
    if (path === "/change-requests/ccr_1/plan") return { body: { plan: setup.stored ?? STORED_PLAN, decisions: {} } }
    if (path === "/change-requests/ccr_1/cancel") {
      status = "cancelled"
      return { body: request() }
    }
    if (path === "/change-requests/ccr_1/apply") {
      if (setup.refuseApply) return setup.refuseApply
      upcoming.push("queued", "applying", setup.applyEndsAs ?? "applied")
      return { body: request() }
    }
    if (path === "/change-requests/ccr_1") {
      status = upcoming.shift() ?? status
      return { body: { ...request(), report: status === "applied" || status === "failed" ? setup.report ?? REPORT : null, runs: [] } }
    }
    return undefined
  }
}

function setUp(options: { interactive?: boolean; confirm?: boolean; setup?: Setup; env?: Record<string, string> } = {}) {
  const cli = harness({ interactive: options.interactive, confirm: options.confirm, env: { OPENWORK_API_KEY: "den_config_token", ...options.env }, routes: configApi(options.setup) })
  const file = join(cli.configDir, "org-config.json")
  writeFileSync(file, JSON.stringify(BLOB))
  const uploads = () => cli.sent("POST", "/v1/config-blobs/change-requests").filter((call) => call.query === "")
  return { ...cli, file, uploads, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("pull saves the chosen areas to a file and says what was left out", async () => {
  const cli = setUp()
  const out = join(cli.configDir, "pulled.json")
  assert.equal(await cli.run("config", "pull", "--areas", "connectors.mcp,members.teams", "--out", out), 0)
  assert.equal(cli.sent("GET", "/v1/config-blobs/export")[0]?.query, "?areas=connectors.mcp%2Cmembers.teams")
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), BLOB)
  assert.match(cli.err.join("\n"), /Left out of the file: settings\.audit \(missing_permission\)/)
  assert.deepEqual(cli.lastJson().areas, ["connectors.mcp", "members.teams"])

  assert.equal(await cli.run("config", "pull"), 0)
  assert.deepEqual(cli.lastJson(), BLOB)
})

test("diff accepts a handwritten file and emits a single line including skip reasons", async () => {
  const preview = { ...PLAN, summary: { ...PLAN.summary, skip: 1 }, areas: [{ area: "members.teams", label: "Teams", items: [{ op: "skip", blob: { name: "Ops" }, reasons: ["Left out by decision"] }] }] }
  const cli = setUp({ setup: { preview } })
  writeFileSync(cli.file, JSON.stringify({ areas: { members: { teams: { specVersion: 1, items: [] } } } }))
  assert.equal(await cli.run("config", "diff", cli.file), 2)
  assert.equal(cli.out.join("\n").split("\n").length, 1)
  assert.deepEqual(cli.lastJson().skipped, [{ area: "members.teams", name: "Ops", why: "Left out by decision" }])
  assert.deepEqual(cli.sent("POST", "/v1/config-blobs/change-requests")[0]?.body, {
    blob: { format: "openwork.config-blob", formatVersion: 1, scope: ["members.teams"], areas: { members: { teams: { specVersion: 1, items: [] } } } }, mode: "merge",
  })
})

test("diff shows the plan at a terminal and stores nothing", async () => {
  const cli = setUp({ interactive: true })
  assert.equal(await cli.run("config", "diff", cli.file, "--mode", "mirror"), 2)
  assert.equal(cli.err.at(-1), [
    "Plan (merge): 1 to create, 1 to update (3 unchanged)",
    "Connectors (connectors.mcp)",
    "  + create Docs",
    "  ~ update Linear",
    '      url: "https://a.test" → "https://b.test"',
    '      teams: +"Platform", -"Sales"',
    "warning: Workbot's model is left as it is.",
  ].join("\n"))
  const sent = cli.sent("POST", "/v1/config-blobs/change-requests")
  assert.deepEqual(sent.map((call) => call.query), ["?dryRun=true"])
  assert.deepEqual(sent[0]?.body, { blob: BLOB, mode: "mirror" })
})

test("diff prints the server's Automation Review note once above the items", async () => {
  const note = "Imported Desktop Automations arrive paused with no next run."
  const preview = { ...PLAN, areas: [{
    area: "members.automations", label: "Automations", reviewNote: note,
    items: ["Morning", "Evening"].map((name) => ({ op: "create", blob: { name } })),
  }] }
  const cli = setUp({ interactive: true, setup: { preview } })
  assert.equal(await cli.run("config", "diff", cli.file), 2)
  assert.match(cli.err.at(-1) ?? "", /Automations \(members\.automations\)\n  Imported Desktop Automations arrive paused with no next run\.\n  \+ create Morning\n  \+ create Evening/)
  assert.equal(cli.err.at(-1)?.split(note).length, 2)
  const json = setUp({ setup: { preview } })
  assert.equal(await json.run("config", "diff", json.file), 2)
  assert.equal(json.lastJson().status, "planned")
})

test("a file the server cannot import fails with its reasons", async () => {
  const cli = setUp({ setup: { preview: null } })
  assert.equal(await cli.run("config", "diff", cli.file), 1)
  assert.equal(cli.lastError().error, "invalid_config_file")
  assert.match(cli.lastError().message, /Unknown area: connectors\.nope/)
  assert.equal(await cli.run("config", "diff", join(cli.configDir, "missing.json")), 1)
  assert.equal(cli.lastError().error, "file_not_found")
  assert.equal(await cli.run("config", "diff", cli.file, "--mode", "replace"), 1)
  assert.equal(cli.lastError().error, "usage")
})

test("push uploads a change request and waits for its plan", async () => {
  const cli = setUp()
  assert.equal(await cli.run("config", "push", cli.file, "--title", "Rotate"), 0)
  assert.deepEqual(cli.uploads()[0]?.body, { blob: BLOB, mode: "merge", title: "Rotate" })
  assert.deepEqual(cli.lastJson().changeRequest, { id: "ccr_1", status: "needs_review", planHash: "sha256:stored" })
  assert.equal(cli.sent("POST", "/v1/config-blobs/change-requests/ccr_1/apply").length, 0)
})

test("deploy stops before uploading when no one can confirm", async () => {
  const cli = setUp()
  assert.equal(await cli.run("config", "deploy", cli.file), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(cli.uploads().length, 0)
})

test("deploy applies the uploaded plan and waits until it is applied", async () => {
  const cli = setUp()
  assert.equal(await cli.run("config", "deploy", cli.file, "--force"), 2)
  assert.equal(cli.uploads().length, 1)
  assert.deepEqual(cli.sent("POST", "/v1/config-blobs/change-requests/ccr_1/apply")[0]?.body, { planHash: "sha256:stored" })
  assert.deepEqual(cli.lastJson(), {
    status: "applied", summary: PLAN.summary, skipped: [], blocked: [], errors: [],
    warnings: ["Workbot's model is left as it is."], changeRequestId: "ccr_1",
  })
})

test("deploy does nothing when the organization already matches the file", async () => {
  const cli = setUp({ setup: { preview: UNCHANGED_PLAN } })
  assert.equal(await cli.run("config", "deploy", cli.file, "--force"), 0)
  assert.equal(cli.lastJson().status, "unchanged")
  assert.equal(cli.uploads().length, 0)
})

test("deploy leaves a request that needs decisions open and applies nothing", async () => {
  const cli = setUp({ setup: { stored: BLOCKED_PLAN } })
  assert.equal(await cli.run("config", "deploy", cli.file, "--force"), 1)
  assert.equal(cli.lastError().error, "decisions_needed")
  assert.equal(cli.lastJson().blocked[0].why, "needs_input; Enter the API key.")
  assert.match(cli.lastError().message, /! create Jira\n\s+needs a decision: needs_input; Enter the API key\./)
  assert.match(cli.lastError().message, /openwork config deploy --request ccr_1/)
  assert.equal(cli.sent("POST", "/v1/config-blobs/change-requests/ccr_1/apply").length, 0)
  assert.equal(cli.sent("POST", "/v1/config-blobs/change-requests/ccr_1/cancel").length, 0)
})

test("declining at the terminal withdraws the uploaded request", async () => {
  const cli = setUp({ interactive: true, confirm: false })
  assert.equal(await cli.run("config", "deploy", cli.file), 1)
  assert.equal(cli.err.at(-1), "Error: Aborted. Change request ccr_1 was withdrawn.")
  assert.equal(cli.sent("POST", "/v1/config-blobs/change-requests/ccr_1/cancel").length, 1)
  assert.equal(cli.sent("POST", "/v1/config-blobs/change-requests/ccr_1/apply").length, 0)
})

test("a deploy that fails part-way reports where it stopped", async () => {
  const cli = setUp({ setup: { applyEndsAs: "failed", report: FAILED_REPORT } })
  assert.equal(await cli.run("config", "deploy", cli.file, "--force"), 1)
  assert.equal(cli.lastError().error, "deploy_failed")
  assert.match(cli.lastError().message, /stopped at Linear \(connectors\.mcp\): The address is already used\.\nApplied before it: 1\. Not reached: 0\./)
})

test("deploy --request applies an uploaded request without uploading again", async () => {
  const cli = setUp({ setup: { alreadyInReview: true } })
  assert.equal(await cli.run("config", "deploy", "--request", "ccr_1", "--force"), 2)
  assert.equal(cli.sent("POST", "/v1/config-blobs/change-requests").length, 0)
  assert.equal(cli.lastJson().status, "applied")
})

test("a refused apply keeps the server's reason and the request id", async () => {
  const cli = setUp({ setup: { refuseApply: { status: 409, body: { error: "change_request_not_approved", message: "This change needs another approval.", status: "approved" } } } })
  assert.equal(await cli.run("config", "deploy", cli.file, "--force"), 1)
  assert.equal(cli.lastError().error, "change_request_not_approved")
  assert.match(cli.lastError().message, /^This change needs another approval\. Change request ccr_1 stays open/)
})

test("a standard API key is told it needs a config token", async () => {
  const cli = harness({ env: { OPENWORK_API_KEY: "den_standard" }, routes: (call) => (call.path.startsWith("/v1/config-blobs") ? { status: 403, body: { error: "config_scope_required", scope: "config:export" } } : undefined) })
  assert.equal(await cli.run("config", "pull"), 1)
  assert.match(JSON.parse(cli.err.at(-1) ?? "null").message, /OPENWORK_API_KEY is not a config token with the config:export scope/)
})

test("downloading with an old sign-in signs in again first", async () => {
  const server = configApi()
  const cli = harness({
    interactive: true,
    routes: (call) => (call.path === "/v1/config-blobs/export" && call.headers.get("authorization") === "Bearer session-1"
      ? { status: 403, body: { error: "reauth", reason: "fresh_auth_required", message: "For security, confirm it's you before downloading configuration." } }
      : server(call)),
  })
  await cli.run("auth", "login")
  assert.equal(await cli.run("config", "pull"), 0)
  assert.deepEqual(cli.sent("GET", "/v1/config-blobs/export").map((call) => call.headers.get("authorization")), ["Bearer session-1", "Bearer session-2"])
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), BLOB)
})

test("status and requests show an uploaded change request", async () => {
  const requests: Route = (call) => (call.path === "/v1/config-blobs/change-requests" && call.method === "GET"
    ? { body: { changeRequests: [{ id: "ccr_1", status: "needs_review", title: "Rotate", mode: "merge", planHash: "sha256:stored", summary: PLAN.summary, errors: [], approvals: [], createdAt: "2026-11-24T00:00:00.000Z" }] } }
    : undefined)
  const server = configApi()
  const cli = harness({ interactive: true, env: { OPENWORK_API_KEY: "den_config_token" }, routes: (call) => requests(call) ?? server(call) })
  assert.equal(await cli.run("config", "requests"), 0)
  assert.match(cli.out.at(-1) ?? "", /^ID\s+STATUS\s+MODE\s+TITLE\s+CHANGES\s+CREATED\nccr_1\s+needs_review\s+merge\s+Rotate\s+2\s+2026-11-24$/)
  assert.equal(cli.sent("GET", "/v1/config-blobs/change-requests")[0]?.query, "?state=open")
  assert.equal(await cli.run("config", "status", "ccr_1"), 0)
  assert.match(cli.out.at(-1) ?? "", /^Change request ccr_1: analyzing \(Rotate\)\nPlan \(merge\): 1 to create, 1 to update \(3 unchanged\)\nApprovals: 0$/)
})

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function buildTestZip(entries: ReadonlyArray<{ name: string; bytes: Uint8Array; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8")
    const data = entry.deflate ? deflateRawSync(entry.bytes) : Buffer.from(entry.bytes)
    const method = entry.deflate ? 8 : 0
    const checksum = crc32(entry.bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(1 << 11, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(entry.bytes.byteLength, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(1 << 11, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(entry.bytes.byteLength, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

test("pull, diff, push, and deploy support .zip config archives with SHA-256 skill files", async () => {
  const fileA = new Uint8Array(Buffer.from("synthetic-asset-alpha\n", "utf8"))
  const fileB = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0x10, 0x20])
  const hashA = createHash("sha256").update(fileA).digest("hex")
  const hashB = createHash("sha256").update(fileB).digest("hex")
  const archiveBlob = {
    format: "openwork.config-blob",
    formatVersion: 1,
    scope: ["plugins.skills"],
    areas: {
      plugins: {
        skills: {
          specVersion: 1,
          items: [{
            id: "cob_1",
            name: "archive-skill",
            spec: {
              type: "skill",
              content: {
                rawSourceText: "---\nname: archive-skill\ndescription: Synthetic.\n---\n\nBody.",
                payload: {
                  files: [
                    { path: "references/a.txt", sha256: hashA, size: fileA.byteLength },
                    { path: "assets/b.bin", sha256: hashB, size: fileB.byteLength },
                  ],
                },
              },
            },
          }],
        },
      },
    },
    omitted: [{ area: "settings.audit", reason: "missing_permission" }],
  }
  const archiveBytes = buildTestZip([
    { name: "blob.json", bytes: new Uint8Array(Buffer.from(JSON.stringify(archiveBlob), "utf8")), deflate: true },
    { name: `assets/${hashA}`, bytes: fileA, deflate: true },
    { name: `assets/${hashB}`, bytes: fileB },
  ])

  const uploadedAssets = new Map<string, Uint8Array>()
  const base = configApi()
  const routes: Route = (call) => {
    if (call.path === "/v1/config-blobs/export" && call.method === "GET") {
      return { bytes: new Uint8Array(archiveBytes), headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="openwork-config-acme.zip"' } }
    }
    if (call.path === "/v1/config-blobs/skill-files/check" && call.method === "POST") {
      const files = (call.body as { files: Array<{ sha256: string }> }).files
      const present = files.map((f) => f.sha256).filter((h) => h === hashA || uploadedAssets.has(h))
      const missing = files.map((f) => f.sha256).filter((h) => !present.includes(h))
      return { body: { present, missing } }
    }
    if (call.path.startsWith("/v1/config-blobs/skill-files/") && call.method === "PUT") {
      const hash = call.path.slice("/v1/config-blobs/skill-files/".length)
      assert.ok(call.rawBody instanceof Uint8Array)
      uploadedAssets.set(hash, call.rawBody)
      return { body: { sha256: hash, size: call.rawBody.byteLength } }
    }
    return base(call)
  }

  const cli = harness({ env: { OPENWORK_API_KEY: "den_config_token" }, routes })

  // pull without --out refuses dumping binary ZIP to stdout.
  assert.equal(await cli.run("config", "pull"), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "archive_requires_out")

  // pull with --out saves the .zip and reports areas + skill file count.
  const pulledZip = join(cli.configDir, "pulled.zip")
  assert.equal(await cli.run("config", "pull", "--out", pulledZip), 0)
  assert.deepEqual(readFileSync(pulledZip), archiveBytes)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), {
    file: pulledZip,
    format: "zip",
    areas: ["plugins.skills"],
    skillFiles: 2,
    omitted: ["settings.audit (missing_permission)"],
  })

  // diff validates the archive locally and previews without uploading any assets.
  assert.equal(await cli.run("config", "diff", pulledZip), 2)
  assert.equal(cli.sent("POST", "/v1/config-blobs/skill-files/check").length, 0)
  assert.equal(cli.calls.filter((c) => c.method === "PUT").length, 0)
  assert.deepEqual(cli.sent("POST", "/v1/config-blobs/change-requests")[0]?.body, { blob: archiveBlob, mode: "merge" })

  // push checks presence, uploads ONLY the missing file (hashB), and submits blob.json.
  assert.equal(await cli.run("config", "push", pulledZip, "--title", "Archive push"), 0)
  assert.equal(cli.sent("POST", "/v1/config-blobs/skill-files/check").length, 1)
  assert.deepEqual([...uploadedAssets.keys()], [hashB])
  assert.deepEqual(uploadedAssets.get(hashB), fileB)
  const submitted = cli.sent("POST", "/v1/config-blobs/change-requests").filter((c) => c.query === "")
  assert.equal(submitted.length, 1)
  assert.deepEqual(submitted[0]?.body, { blob: archiveBlob, mode: "merge", title: "Archive push" })

  // deploy works end-to-end with a .zip archive.
  assert.equal(await cli.run("config", "deploy", pulledZip, "--force"), 2)
  assert.equal(JSON.parse(cli.out.at(-1) ?? "null").status, "applied")

  // A corrupted archive fails locally before any API call is made.
  const corruptedZip = join(cli.configDir, "corrupted.zip")
  const badBytes = buildTestZip([
    { name: "blob.json", bytes: new Uint8Array(Buffer.from(JSON.stringify(archiveBlob), "utf8")) },
    { name: `assets/${hashA}`, bytes: fileA },
    { name: `assets/${hashB}`, bytes: new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) }, // wrong content, same size
  ])
  writeFileSync(corruptedZip, badBytes)
  const callsBefore = cli.calls.length
  assert.equal(await cli.run("config", "push", corruptedZip), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "invalid_config_file")
  assert.match(JSON.parse(cli.err.at(-1) ?? "null").message, /SHA-256 verification/)
  assert.equal(cli.calls.length, callsBefore)
})
