import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { channel } from "node:diagnostics_channel"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"
import { buildZip, DOCX_MIME } from "@openwork/workbook"

const chats = "/v1/cloud/chats"
const remote = "/v1/remote-sessions"
const newId = prefix => `${prefix}_${randomUUID().replaceAll("-", "")}`

function requireStatus(result, status, operation) {
  assert.equal(result.status, status, operation)
  return result.body
}

function file(name, mime, bytes) {
  return { name, mime, data: Buffer.from(bytes).toString("base64") }
}

function messageText(content) {
  if (typeof content === "string") return content
  return Array.isArray(content) ? content.filter(part => part?.type === "text").map(part => part.text).join("") : ""
}

// Witness native model input without changing the deterministic model or reading its headers.
function observeModel(t, modelUrl, cases) {
  const url = new URL(modelUrl)
  const channelStart = channel("http.server.request.start")
  const requests = []
  const observe = ({ request }) => {
    if (request.socket.localAddress !== "127.0.0.1" || request.socket.localPort !== Number(url.port) ||
        request.method !== "POST" || request.url !== `${url.pathname}/chat/completions`) return
    const chunks = []
    let size = 0
    request.on("data", chunk => {
      size += chunk.length
      if (size <= 1024 * 1024) chunks.push(chunk)
    })
    request.once("end", () => {
      if (size > 1024 * 1024) return
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")) } catch { return }
      if (!Array.isArray(body?.messages)) return
      const content = body.messages.findLast(message => message?.role === "user")?.content
      const latest = messageText(content)
      const match = cases.find(({ prompt }) => latest.includes(prompt))
      if (!match) return
      requests.push({
        prompt: match.prompt,
        images: Array.isArray(content) ? content.filter(part => part.type === "image_url").map(part => part.image_url.url) : [],
        hasAttachments: match.markers.every(marker => latest.includes(marker)),
        plan: body.messages.some(message => messageText(message.content).includes("You are in Plan mode.")),
      })
    })
  }
  channelStart.subscribe(observe)
  t.after(() => channelStart.unsubscribe(observe))
  return requests
}

test("a Cloud chat member can send files in Build and Plan, retry safely, and privately download after restart", { timeout: 180_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    "Unset model overrides to use the deterministic loopback model")
  const root = await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-attachments-"))
  let close
  t.after(async () => {
    try { await close?.() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const cloud = await startLocalCloud({ root, web: false, modelCompletion: ({ prompt }) => {
    if (prompt.includes("Reply with only the title.")) return { delta: { content: "Review attached notes" }, finish: "stop" }
  } })
  close = cloud.close
  const { den, denUrl, host, model, modelId, orgId, owner } = cloud
  const first = den.as(owner, orgId)
  const sessionId = newId("ses")
  const chat = { sessionId, title: "New chat" }
  const reference = { cloudChat: true, sessionId }
  const historyPath = `${chats}/${sessionId}/runs`
  const markers = Array.from({ length: 6 }, () => `attachment-${randomUUID()}`)
  const word = await buildZip([{ name: "word/document.xml", data: Buffer.from(`<w:document><w:body><w:p><w:r><w:t>${markers[3]}</w:t></w:r></w:p></w:body></w:document>`) }])
  const binary = new Uint8Array(6 * 1024 * 1024).fill(239)
  binary.set([0, 255, 1, 128, 13, 10])
  const build = {
    ...reference,
    messageId: newId("msg"),
    prompt: "Read the contents of the attached text note.",
    expectedBindingRevision: null,
    agent: "build",
    model: { providerId: "openwork", modelId },
    files: [file("note.txt", "text/plain", `Café ${markers[0]}\n`), file("payload.bin", "application/octet-stream", binary)],
  }
  const plan = {
    ...build,
    messageId: newId("msg"),
    prompt: "Plan an update using the attached table and Markdown note.",
    agent: "plan",
    files: [file("table.csv", "text/csv", `name,marker\r\ntest,${markers[1]}\r\n`), file("note.md", "text/markdown", `# ${markers[2]}\n`), file("brief.docx", DOCX_MIME, word)],
  }
  const folder = {
    ...build,
    messageId: newId("msg"),
    prompt: "Summarize the attached folder.",
    files: [
      { ...file("style.css", "text/css", `/* ${markers[4]} */\n`), path: "site/css/style.css" },
      { ...file("index.txt", "text/plain", `${markers[5]}\n`), path: "site/index.txt" },
      file("style.css", "text/css", "body{}\n"),
    ],
  }
  assert.ok(markers.every(marker => !`${build.prompt} ${plan.prompt} ${folder.prompt}`.includes(marker)))
  const sharp = createRequire(new URL("../../den-api/package.json", import.meta.url))("sharp")
  const png = (width, height) => sharp({ create: { width, height, channels: 3, background: "#267ad4" } }).png({ compressionLevel: 0 }).toBuffer()
  const photos = {
    ...build, messageId: newId("msg"), prompt: "Compare the two pictures.",
    files: [file("small.png", "image/png", await png(32, 32)), file("large.png", "image/png", await png(1600, 1200))],
  }
  const modelRequests = observeModel(t, model.url, [
    { prompt: photos.prompt, markers: [] },
    { prompt: build.prompt, markers: markers.slice(0, 1) },
    { prompt: plan.prompt, markers: markers.slice(1, 4) },
    { prompt: folder.prompt, markers: [...markers.slice(4), "site/css/style.css", "site/index.txt"] },
  ])
  const load = async () => requireStatus(await first("POST", `${remote}/read`, { ...reference, limit: 60 }), 200, "read chat transcript")
  const history = async () => requireStatus(await first("GET", historyPath), 200, "read run history")
  const send = turn => first("POST", `${remote}/send`, turn)
  const listedTitle = async () => requireStatus(await first("GET", chats), 200, "reload chat directory")
    .chats.find(item => item.sessionId === sessionId)?.title
  async function rename(title) {
    const response = await fetch(`${denUrl}${chats}/engine/opencode2/api/session/${sessionId}`, {
      method: "PATCH", headers: { authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId, "content-type": "application/json" },
      body: JSON.stringify({ title }), signal: t.signal,
    })
    await response.body?.cancel()
    assert.ok(response.ok)
  }
  async function accept(turn, alreadyPresent) {
    const receipt = requireStatus(await send(turn), 200, "send Cloud attachment turn")
    assert.equal(receipt.target, "cloud")
    assert.equal(receipt.sessionId, sessionId)
    assert.equal(receipt.messageId, turn.messageId)
    assert.equal(receipt.alreadyPresent, alreadyPresent)
    assertNotEncoded(receipt)
  }
  async function complete(turn) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const runs = await history()
      assertNotEncoded(runs)
      const run = runs.runs.find(candidate => candidate.messageId === turn.messageId)
      if (run?.status === "completed") return run
      assert.ok(!["failed", "cancelled", "unknown"].includes(run?.status), "The native run did not succeed")
      await delay(200, undefined, { signal: t.signal })
    }
    assert.fail("The native run did not complete")
  }
  function assertNotEncoded(payload) {
    const serialized = JSON.stringify(payload)
    for (const { data } of [...build.files, ...plan.files, ...folder.files]) {
      assert.ok(!serialized.includes(data), "The JSON response exposed attachment base64")
    }
    assert.ok(!serialized.includes(";base64,"), "The JSON response exposed an inline attachment URI")
  }
  function assertUserFileMetadata(snapshot, turn) {
    const messages = snapshot.messages.filter(message => message.role === "user" && message.id === turn.messageId)
    assert.equal(messages.length, 1, "Exactly one user message may exist for each accepted ID")
    const [message] = messages
    assert.equal(message.text, turn.prompt)
    assert.equal(message.files?.length, turn.files.length)
    for (const [index, { name, mime, path }] of turn.files.entries()) {
      const actual = message.files[index]
      // The native engine may classify CSV and Markdown bytes as plain text.
      assert.ok(actual.mime === mime || (mime.startsWith("text/") && actual.mime === "text/plain") ||
        (mime === DOCX_MIME && ["application/zip", "application/octet-stream"].includes(actual.mime)))
      assert.deepEqual(actual, path === undefined ? { name, mime: actual.mime } : { name, mime: actual.mime, path })
    }
    assertNotEncoded(snapshot)
    assert.ok(markers.every(marker => !JSON.stringify(message).includes(marker)), "User rows expose metadata only")
  }
  const attachmentPath = (turn, index, session = sessionId) => `${chats}/${session}/messages/${turn.messageId}/files/${index}`
  function download(path, member = owner, extraHeaders = {}) {
    const headers = { origin: "http://localhost:3005", "x-openwork-org-id": orgId, ...extraHeaders }
    if (member) headers.authorization = `Bearer ${member.token}`
    return fetch(`${denUrl}${path}`, { headers, redirect: "error", signal: t.signal })
  }
  async function expectDeniedDownload(path, status, member, headers) {
    const response = await download(path, member, headers)
    await response.body?.cancel()
    assert.equal(response.status, status, "Den must not return bytes from an inaccessible attachment")
  }
  async function assertDownload(turn, index) {
    const expected = turn.files[index]
    const response = await download(attachmentPath(turn, index))
    assert.equal(response.status, 200, "download owned attachment")
    assert.match(response.headers.get("content-disposition") ?? "", /^attachment\b/i)
    assert.ok(response.headers.get("content-disposition")?.includes(expected.name), "Download lost its filename")
    assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/)
    assert.equal(response.headers.get("x-content-type-options"), "nosniff")
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(expected.data, "base64"))
  }

  assert.deepEqual(requireStatus(await first("GET", `${chats}/composer`), 200, "load Cloud composer options"), {
    modelId, agents: ["build", "plan"],
  })
  assert.deepEqual(requireStatus(await first("POST", chats, chat), 200, "create private Cloud chat"), chat)
  assert.deepEqual(requireStatus(await first("GET", `${chats}/${sessionId}/computer`), 200, "check no Computer is selected"), {
    computerId: null, revision: null, approval: "auto", label: null, folder: null,
  })

  for (const overrides of [
    { files: [{ ...build.files[0], data: "not base64!" }] },
    { files: [{ ...build.files[0], name: "../note.txt" }] },
    { files: [{ ...build.files[0], path: "../note.txt" }] },
    { files: [{ ...build.files[0], path: "/docs/note.txt" }] },
    { files: [{ ...build.files[0], path: "docs/other.txt" }] },
    { files: [{ ...build.files[0], path: "docs/note.txt" }, { ...build.files[0], path: "docs/note.txt" }] },
    { files: [{ ...build.files[0], mime: "https://example.test/note.txt" }] },
    { agent: "unknown" },
  ]) {
    requireStatus(await send({ ...build, ...overrides }), 400, "reject malformed Cloud prompt before admission")
  }
  assert.deepEqual((await history()).runs, [])
  assert.deepEqual((await load()).messages, [])

  await accept(build, false)
  const buildRun = await complete(build)
  await accept(build, true)
  const changed = file("note.txt", "text/plain", "Different bytes, same name\n")
  for (const overrides of [{ files: [changed, build.files[1]] }, { agent: "plan" }]) {
    const conflict = requireStatus(await send({ ...build, ...overrides }), 409, "reject a changed turn with the accepted message ID")
    assert.equal(conflict.error, "cloud_run_message_conflict")
    assertNotEncoded(conflict)
  }
  assertUserFileMetadata(await load(), build)
  await assertDownload(build, 0)
  await assertDownload(build, 1)
  assert.ok(modelRequests.some(input => input.prompt === build.prompt && input.hasAttachments && !input.plan),
    "The native Build model request must contain the file marker absent from the prompt")
  t.diagnostic("The real workerd model request included the attached text with no hosted Computer selected.")

  assert.equal(await listedTitle(), "Review attached notes")
  await rename("New chat")
  await accept(plan, false)
  const planRun = await complete(plan)
  assertUserFileMetadata(await load(), plan)
  assert.ok(modelRequests.some(input => input.prompt === plan.prompt && input.hasAttachments), "Plan request must include the CSV and Markdown markers")
  assert.ok(modelRequests.some(input => input.prompt === plan.prompt && input.hasAttachments && input.plan),
    "The native model request must contain Plan instructions and the CSV and Markdown markers")
  const beforeFolder = await history()
  assert.deepEqual(beforeFolder.runs.map(run => run.id).sort(), [buildRun.id, planRun.id].sort())

  await accept(folder, false)
  const folderRun = await complete(folder)
  assertUserFileMetadata(await load(), folder)
  assert.ok(modelRequests.some(input => input.prompt === folder.prompt && input.hasAttachments),
    "The native model request must name each folder file by its path")
  const moved = [{ ...folder.files[0], path: "site/style.css" }, ...folder.files.slice(1)]
  assert.equal(requireStatus(await send({ ...folder, files: moved }), 409, "reject a changed path with the accepted message ID").error, "cloud_run_message_conflict")
  await assertDownload(folder, 0)
  t.diagnostic("The real workerd model request named each folder file by its path.")

  assert.equal(await listedTitle(), "Review attached notes")
  await rename("My notes")
  const unreadable = file("unreadable.png", "image/png", binary)
  requireStatus(await send({ ...photos, files: [unreadable] }), 400, "reject a corrupt oversized image before admission")
  await accept(photos, false)
  const photoRun = await complete(photos)
  const images = modelRequests.find(input => input.prompt === photos.prompt)?.images ?? []
  assert.equal(images.length, 2, "Both small and large images must arrive as model image parts")
  for (const uri of images) {
    assert.match(uri.slice(0, 32), /^data:image\/(png|jpeg);base64,/)
    const pixel = await sharp(Buffer.from(uri.split(",")[1], "base64")).resize(1, 1).raw().toBuffer()
    assert.ok(Math.abs(pixel[2] - 212) < 5)
  }
  await host.restart()
  await accept(photos, true)
  await assertDownload(photos, 1)
  assertUserFileMetadata(await load(), photos)
  assert.equal(await listedTitle(), "My notes")
  await accept(folder, true)
  assertUserFileMetadata(await load(), folder)
  await assertDownload(folder, 0)
  await assertDownload(folder, 1)
  await assertDownload(folder, 2)
  await accept(plan, true)
  await accept(build, true)
  assert.deepEqual((await history()).runs.map(run => run.id).sort(), [buildRun.id, planRun.id, folderRun.id, photoRun.id].sort())
  const persisted = await load()
  assertUserFileMetadata(persisted, build)
  assertUserFileMetadata(persisted, plan)
  await assertDownload(build, 1)
  await assertDownload(plan, 0)
  await assertDownload(plan, 1)
  await assertDownload(plan, 2)
  t.diagnostic("Restart preserved file metadata, exact download bytes, and one run per accepted message ID.")

  await expectDeniedDownload(attachmentPath(build, 0), 401, null)
  await expectDeniedDownload(attachmentPath(build, 2), 404, owner)
  const otherChat = { sessionId: newId("ses"), title: "A different private chat" }
  requireStatus(await first("POST", chats, otherChat), 200, "create another private Cloud chat")
  await expectDeniedDownload(attachmentPath(build, 0, otherChat.sessionId), 404, owner)
  const member = await den.newMember(owner, orgId, "Other Attachment Member")
  requireStatus(await first("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: false }), 200, "remove the second member's Web seat")
  await expectDeniedDownload(attachmentPath(build, 0), 403, member)
  requireStatus(await first("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }), 200, "entitle a second member")
  requireStatus(await den.as(member, orgId)("GET", `${chats}/composer`), 200, "verify the second member's Cloud access")
  await expectDeniedDownload(attachmentPath(build, 0), 404, member)
  await expectDeniedDownload(attachmentPath(build, 0), 404, member, { "x-openwork-chat-owner": `${orgId}:${owner.userId}` })
})
