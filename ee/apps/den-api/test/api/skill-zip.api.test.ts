/**
 * Skills as ZIP archives, in the layout Anthropic's Agent Skills use: import a
 * Claude skill folder as a new private skill, upload a new version, and
 * download a skill as an archive that imports again unchanged.
 */
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text, type Session } from "./harness.js"
import { buildZip, readSkillZip, writeSkillZip } from "../../src/skill-zip.js"

const den = await bootDen()
after(() => den.close())

// The harness's own request helper sends JSON and reads text; archives need bytes.
async function send(session: Session, orgId: string, method: "GET" | "POST", path: string, form?: FormData) {
  const headers = new Headers({ origin: "http://localhost:3005", authorization: `Bearer ${session.token}`, "x-openwork-org-id": orgId })
  if (session.cookie) headers.set("cookie", session.cookie)
  const response = await den.app.request(new URL(path, "http://127.0.0.1:8790").toString(), { method, headers, body: form })
  const bytes = Buffer.from(await response.arrayBuffer())
  const json = response.headers.get("content-type")?.includes("json") ? JSON.parse(bytes.toString("utf8")) : null
  return { status: response.status, headers: response.headers, bytes, json }
}

function zipForm(zip: Buffer, fields: Record<string, string> = {}) {
  const form = new FormData()
  form.set("file", new File([new Uint8Array(zip)], "skill.zip", { type: "application/zip" }))
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return form
}

const bytes = (value: string) => new Uint8Array(Buffer.from(value, "utf8"))
const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10])

test("a Claude skill folder imports as a private skill, takes a new version from a ZIP, and downloads as one", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Alex Admin"), "Skill zip org")
  const casey = await den.newMember(owner, orgId, "Casey Creator")
  const nova = await den.newMember(owner, orgId, "Nova Newcomer")
  const caseyToken = await den.mintMcpToken(casey, orgId)

  const skillName = `brand-report-${den.stamp}`
  const skillMarkdown = `---\nname: ${skillName}\ndescription: Builds the quarterly brand report.\n---\n\nUse assets/logo.png and run scripts/build.py.`
  const claudeZip = buildZip([
    { name: `${skillName}/SKILL.md`, bytes: bytes(skillMarkdown) },
    { name: `${skillName}/scripts/build.py`, bytes: bytes("print('zip import proof')\n") },
    { name: `${skillName}/assets/logo.png`, bytes: logo },
    { name: `__MACOSX/${skillName}/._SKILL.md`, bytes: logo },
  ])

  // Import: a private plugin named after the skill, with every file.
  const imported = await send(casey, orgId, "POST", "/v1/plugins/skill-zip", zipForm(claudeZip))
  assert.equal(imported.status, 201, JSON.stringify(imported.json))
  assert.equal(field(imported.json, "item", "name"), skillName)
  const loaded = await den.callMcpTool(caseyToken, "get_skill", { name: skillName })
  assert.equal(loaded.isError, false, loaded.raw.slice(0, 400))
  assert.deepEqual(list(field(loaded.structured, "files")).map((file) => file.path), ["assets/logo.png", "scripts/build.py"])
  const script = await den.callMcpTool(caseyToken, "get_skill", { name: skillName, file: "scripts/build.py" })
  assert.equal(script.text, "print('zip import proof')\n")
  const configObjectId = String(field(loaded.structured, "capability")).split(":")[2] ?? ""

  // Download: the folder layout, byte for byte, and only for members who can see the skill.
  const downloaded = await send(casey, orgId, "GET", `/v1/config-objects/${configObjectId}/skill-zip`)
  assert.equal(downloaded.status, 200)
  assert.equal(downloaded.headers.get("content-type"), "application/zip")
  assert.equal(downloaded.headers.get("content-disposition"), `attachment; filename="${skillName}.zip"`)
  const archive = readSkillZip(downloaded.bytes)
  assert.equal(archive.folder, skillName)
  assert.equal(archive.skillMarkdown, skillMarkdown)
  assert.deepEqual(archive.files.map((file) => [file.path, [...file.bytes]]), [["assets/logo.png", [...logo]], ["scripts/build.py", [...bytes("print('zip import proof')\n")]]])
  assert.equal((await send(nova, orgId, "GET", `/v1/config-objects/${configObjectId}/skill-zip`)).status, 403)

  // A new version from a ZIP replaces the files; a member who cannot see the skill cannot upload one.
  const next = writeSkillZip({ folder: skillName, skillMarkdown: `${skillMarkdown}\nThen email it.`, files: [{ path: "templates/report.md", bytes: bytes("# Report\n") }] })
  assert.equal((await send(nova, orgId, "POST", `/v1/config-objects/${configObjectId}/skill-zip`, zipForm(next))).status, 403)
  const updated = await send(casey, orgId, "POST", `/v1/config-objects/${configObjectId}/skill-zip`, zipForm(next))
  assert.equal(updated.status, 201, JSON.stringify(updated.json))
  const reloaded = await den.callMcpTool(caseyToken, "get_skill", { name: skillName })
  assert.deepEqual(list(field(reloaded.structured, "files")).map((file) => file.path), ["templates/report.md"])
  assert.match(text(field(reloaded.structured, "content"), "content"), /Then email it\./)

  // The downloaded archive imports again, here under another plugin name.
  const reimported = await send(casey, orgId, "POST", "/v1/plugins/skill-zip", zipForm(downloaded.bytes, { pluginName: "Brand report copy" }))
  assert.equal(reimported.status, 201, JSON.stringify(reimported.json))
  assert.equal(field(reimported.json, "item", "name"), "Brand report copy")
})

test("an archive that is not one skill is refused with what to fix", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Robin Refused"), "Bad zip org")
  const cases: Array<[Buffer, RegExp]> = [
    [Buffer.from("not a zip"), /not a ZIP archive/],
    [buildZip([{ name: "README.md", bytes: bytes("hi") }]), /No SKILL.md found/],
    [buildZip([{ name: "a/SKILL.md", bytes: bytes("x") }, { name: "b/SKILL.md", bytes: bytes("x") }]), /several skills/],
    [buildZip([{ name: "SKILL.md", bytes: bytes("no frontmatter") }]), /frontmatter/],
  ]
  for (const [zip, message] of cases) {
    const refused = await send(owner, orgId, "POST", "/v1/plugins/skill-zip", zipForm(zip))
    assert.equal(refused.status, 400, summary({ status: refused.status, body: refused.json, text: "", headers: refused.headers }))
    assert.match(String(field(refused.json, "message")), message)
  }
  const noFile = await send(owner, orgId, "POST", "/v1/plugins/skill-zip", new FormData())
  assert.equal(noFile.status, 400)
  assert.equal(field(noFile.json, "error"), "invalid_skill_zip")
})

test("a signed-in member gets a one-route upload ticket and sends a skill archive straight to den-api with it", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Tara Ticket"), "Skill zip ticket org")
  const skillName = `ticket-skill-${den.stamp}`
  const zip = buildZip([
    { name: `${skillName}/SKILL.md`, bytes: bytes(`---\nname: ${skillName}\ndescription: Uploaded with a ticket.\n---\n\nUse references/brand.png.`) },
    { name: `${skillName}/references/brand.png`, bytes: logo },
  ])

  const issued = await send(owner, orgId, "POST", "/v1/plugins/skill-zip/upload-ticket")
  assert.equal(issued.status, 201, JSON.stringify(issued.json))
  const ticket = String(field(issued.json, "ticket"))
  assert.match(String(field(issued.json, "uploadUrl")), /\/v1\/plugins\/skill-zip$/)

  async function withTicket(method: "GET" | "POST", path: string, form?: FormData) {
    const response = await den.app.request(new URL(path, "http://127.0.0.1:8790").toString(), {
      method,
      headers: new Headers({ origin: "http://localhost:3005", authorization: `Bearer ${ticket}` }),
      body: form,
    })
    return response.status
  }

  assert.equal(await withTicket("GET", "/v1/plugins"), 401)
  assert.equal(await withTicket("POST", "/v1/plugins/skill-zip/upload-ticket"), 401)
  assert.equal(await withTicket("POST", "/v1/plugins/skill-zip", zipForm(zip)), 201)
  const ownerToken = await den.mintMcpToken(owner, orgId)
  const loaded = await den.callMcpTool(ownerToken, "get_skill", { name: skillName })
  assert.deepEqual(list(field(loaded.structured, "files")).map((file) => file.path), ["references/brand.png"])

  const tampered = `${ticket.slice(0, -2)}xx`
  const tamperedStatus = (await den.app.request(new URL("/v1/plugins/skill-zip", "http://127.0.0.1:8790").toString(), {
    method: "POST",
    headers: new Headers({ authorization: `Bearer ${tampered}` }),
    body: zipForm(zip),
  })).status
  assert.equal(tamperedStatus, 401)

  const agentTicket = await den.app.request(new URL("/v1/plugins/skill-zip/upload-ticket", "http://127.0.0.1:8790").toString(), {
    method: "POST",
    headers: new Headers({ authorization: `Bearer ${ownerToken}`, "x-openwork-org-id": orgId }),
  })
  assert.equal(agentTicket.status, 401)
})

test("a member who can view a skill gets a download ticket for that skill only and downloads its archive straight from den-api", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Dana Download"), "Skill zip download ticket org")
  const outsider = await den.newMember(owner, orgId, "Omar Outsider")
  const skillName = `download-ticket-skill-${den.stamp}`
  const zip = buildZip([
    { name: `${skillName}/SKILL.md`, bytes: bytes(`---\nname: ${skillName}\ndescription: Downloaded with a ticket.\n---\n\nUse references/brand.png.`) },
    { name: `${skillName}/references/brand.png`, bytes: logo },
  ])
  assert.equal((await send(owner, orgId, "POST", "/v1/plugins/skill-zip", zipForm(zip))).status, 201)
  const ownerToken = await den.mintMcpToken(owner, orgId)
  const loaded = await den.callMcpTool(ownerToken, "get_skill", { name: skillName })
  const configObjectId = String(field(loaded.structured, "capability")).split(":")[2] ?? ""
  const downloadPath = `/v1/config-objects/${configObjectId}/skill-zip`

  assert.equal((await send(outsider, orgId, "POST", `${downloadPath}/download-ticket`)).status, 403)

  const issued = await send(owner, orgId, "POST", `${downloadPath}/download-ticket`)
  assert.equal(issued.status, 201, JSON.stringify(issued.json))
  const ticket = String(field(issued.json, "ticket"))
  assert.ok(String(field(issued.json, "downloadUrl")).endsWith(downloadPath))

  async function withTicket(method: "GET" | "POST", path: string, form?: FormData) {
    return den.app.request(new URL(path, "http://127.0.0.1:8790").toString(), {
      method,
      headers: new Headers({ origin: "http://localhost:3005", authorization: `Bearer ${ticket}` }),
      body: form,
    })
  }

  assert.equal((await withTicket("POST", downloadPath, zipForm(zip))).status, 401)
  assert.equal((await withTicket("POST", "/v1/plugins/skill-zip", zipForm(zip))).status, 401)
  assert.equal((await withTicket("GET", `/v1/config-objects/${configObjectId}`)).status, 401)
  const downloaded = await withTicket("GET", downloadPath)
  assert.equal(downloaded.status, 200)
  assert.equal(downloaded.headers.get("content-disposition"), `attachment; filename="${skillName}.zip"`)
  const archive = readSkillZip(Buffer.from(await downloaded.arrayBuffer()))
  assert.deepEqual(archive.files.map((file) => [file.path, [...file.bytes]]), [["references/brand.png", [...logo]]])
})

test("a skill synced from a repository is read-only: edits are refused with where to change it, reads and downloads still work", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Sam Synced"), "Synced skill org")
  const ownerToken = await den.mintMcpToken(owner, orgId)
  const skillName = `synced-skill-${den.stamp}`
  const skillMarkdown = `---\nname: ${skillName}\ndescription: Comes from the brand repository.\n---\n\nUse references/brand.png.`
  const imported = await send(owner, orgId, "POST", "/v1/plugins/skill-zip", zipForm(buildZip([
    { name: `${skillName}/SKILL.md`, bytes: bytes(skillMarkdown) },
    { name: `${skillName}/references/brand.png`, bytes: logo },
  ])))
  assert.equal(imported.status, 201, JSON.stringify(imported.json))
  const loaded = await den.callMcpTool(ownerToken, "get_skill", { name: skillName })
  const configObjectId = String(field(loaded.structured, "capability")).split(":")[2] ?? ""

  const { db } = await import("../../src/db.js")
  const { ConfigObjectTable } = await import("@openwork-ee/den-db/schema")
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  await db.update(ConfigObjectTable).set({ sourceMode: "connector" }).where(eq(ConfigObjectTable.id, configObjectId))

  const edit = await den.request(owner.token, "POST", `/v1/config-objects/${configObjectId}/versions`, { orgId, body: { input: { rawSourceText: `${skillMarkdown}\nEdited here.` } } })
  assert.equal(edit.status, 409, summary(edit))
  assert.equal(field(edit.body, "error"), "source_managed")
  assert.match(String(field(edit.body, "message")), /read-only here\. Change it in the repository/)

  const zipEdit = await send(owner, orgId, "POST", `/v1/config-objects/${configObjectId}/skill-zip`, zipForm(writeSkillZip({ folder: skillName, skillMarkdown, files: [] })))
  assert.equal(zipEdit.status, 409, JSON.stringify(zipEdit.json))
  assert.equal(field(zipEdit.json, "error"), "source_managed")

  const agentEdit = await den.callMcpTool(ownerToken, "update_skill", { skillId: configObjectId, skillMarkdown: `${skillMarkdown}\nEdited by an agent.` })
  assert.match(agentEdit.raw, /source_managed/)

  const unchanged = await den.callMcpTool(ownerToken, "get_skill", { name: skillName })
  assert.equal(text(field(unchanged.structured, "content"), "content").includes("Edited"), false)
  assert.deepEqual(list(field(unchanged.structured, "files")).map((file) => file.path), ["references/brand.png"])
  assert.equal((await send(owner, orgId, "GET", `/v1/config-objects/${configObjectId}/skill-zip`)).status, 200)
})
