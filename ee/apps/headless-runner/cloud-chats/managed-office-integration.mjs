import assert from "node:assert/strict"
import { mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { extractOfficeText } from "../../../../packages/workbook/src/index.ts"
import { startLocalCloud } from "./local.mjs"
import { officeImage } from "./local-office.mjs"
import { managedChats } from "./managed-chat.mjs"

const office = "application/vnd.openxmlformats-officedocument"
const script = `from pptx import Presentation
from docx import Document
from openpyxl import Workbook

deck = Presentation()
slide = deck.slides.add_slide(deck.slide_layouts[0])
slide.shapes.title.text = "Quarterly review"
slide.placeholders[1].text = "Made by a script in the Cloud sandbox"
deck.save("review.pptx")

report = Document()
report.add_heading("Quarterly report", 1)
report.add_paragraph("Revenue grew in every region.")
report.save("report.docx")

book = Workbook()
book.active.title = "Revenue"
book.active.append(["Region", "Revenue"])
book.active.append(["North", 4200])
book.save("revenue.xlsx")
print("made three files")`

test("an agent-run script makes real PowerPoint, Word and Excel files in the local Cloud sandbox", {
  timeout: 600_000, skip: process.env.OPENWORK_CHAT_OFFICE_LIVE === "1" ? false : "Set OPENWORK_CHAT_OFFICE_LIVE=1. The first run downloads a pinned Python image and wheels.",
}, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL?.trim() && !process.env.OPENWORK_CHAT_MODEL_ID?.trim(),
    "Unset the model overrides to use the deterministic local fixture")
  const root = await realpath(await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-office-")))
  const { den, denUrl, orgId, owner, managed, close } = await startLocalCloud({ root, web: false, managedSandbox: true, officeTools: true })
  t.after(() => close())
  assert.equal(managed.image, officeImage())
  const thread = managedChats(t)(den.as(owner, orgId), "Office proof")
  await thread.create()
  const { revision } = await thread.select(null)
  const wrote = await thread.turn(`write /shared/make.py with ${script}`, revision)
  assert.deepEqual(wrote.calls.map(part => part.name), ["write"])
  assert.equal((await thread.binding()).revision, revision)
  const ran = await thread.turn("run in /shared: python3 make.py", revision)
  assert.deepEqual(ran.calls.map(part => part.name), ["shell"])
  assert.ok(ran.calls[0].output?.includes("made three files") && !ran.calls[0].output.includes("Exited with code"), JSON.stringify(ran.calls[0]).slice(0, 600))
  assert.equal(managed.created.length, 1)

  const open = async path => {
    const response = await fetch(`${denUrl}${thread.bindingPath}/file/bytes`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.token}`, "x-openwork-org-id": orgId, origin: "http://localhost:3005", "content-type": "application/json" },
      body: JSON.stringify({ path, revision }),
      signal: t.signal,
    })
    assert.equal(response.status, 200, `open ${path}`)
    return { type: response.headers.get("content-type"), bytes: new Uint8Array(await response.arrayBuffer()) }
  }
  const deck = await open("review.pptx")
  assert.equal(deck.type, `${office}.presentationml.presentation`)
  const slides = await extractOfficeText("pptx", deck.bytes)
  assert.ok(slides.includes("Quarterly review") && slides.includes("Made by a script in the Cloud sandbox"), slides.slice(0, 300))
  const report = await open("report.docx")
  assert.equal(report.type, `${office}.wordprocessingml.document`)
  assert.ok((await extractOfficeText("docx", report.bytes)).includes("Revenue grew in every region."))
  const book = await open("revenue.xlsx")
  assert.equal(book.type, `${office}.spreadsheetml.sheet`)
  const cells = await extractOfficeText("xlsx", book.bytes)
  assert.ok(cells.includes("North") && cells.includes("4200"), cells.slice(0, 300))
  t.diagnostic(`A script run by the agent made a ${deck.bytes.length}-byte .pptx, a ${report.bytes.length}-byte .docx and a ${book.bytes.length}-byte .xlsx; each opened through the byte route and was read by the Office preview reader.`)
})
