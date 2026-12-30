import { afterAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true, handleDisabledFileLoadingAsSuccess: true } })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const { act } = await import("react")
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})
const { buildZip, utf8Bytes } = await import("@openwork/workbook")
const { createRoot } = await import("react-dom/client")
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query")
const { DenApiError } = await import("../src/app/lib/den")
const { TooltipProvider } = await import("../src/components/ui/tooltip")
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
const { ArtifactPanel } = await import("../src/react-app/domains/session/artifacts/artifact-panel")
const { openTargetFromLocalPath } = await import("../src/react-app/domains/session/artifacts/resolve-open-target")
const { cloudFileService } = await import("../src/react-app/domains/session/remote-threads/cloud-file-service")
const { CloudFilePanel } = await import("../src/react-app/domains/session/remote-threads/cloud-native-surface")

const page = `<!DOCTYPE html><html><head><title>Lumen</title>
<link rel="stylesheet" href="style.css?v=2"><link rel="stylesheet" href="https://example.com/font.css"><link rel="icon" href="icon.png">
</head><body><h1>Lumen</h1><script src="./script.js"></script><script src="//cdn.example.com/lib.js"></script><script>window.inline = 1</script></body></html>`
const files: Record<string, string> = {
  "site/index.html": page,
  "site/style.css": "h1 { color: rebeccapurple }",
  "site/script.js": 'document.title = "</script><b>ran"',
  "notes.txt": "plain notes",
  "notes.md": "# Plan",
  "Makefile": "build:\n\techo done",
}
const missing = () => new DenApiError(409, "computer_call_failed", "That path does not exist on this computer.")
const shared = async (path: string) => {
  const content = files[path]
  if (content === undefined) throw missing()
  return { path: `/shared/${path}`, content }
}

type Bytes = (path: string) => Promise<{ data: ArrayBuffer; contentType: string }>
const noBytes: Bytes = async () => { throw new DenApiError(409, "file_bytes_unsupported", "This file type can’t be opened from this computer yet.") }

async function mount(path: string, read: (path: string) => Promise<{ path: string; content: string }>, bound = true, surface = true,
  sandbox: { bytes: Bytes; workspace?: boolean; computerId?: string; refreshed?: { computerId: string; revision: string } } | null = null) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const calls: { path: string; revision: string }[] = []
  const byteCalls: { path: string; revision: string }[] = []
  const client = {
    ...(sandbox?.workspace ? {
      async cloudWorkspaceFile(_org: string, _session: string, input: import("@openwork/types/den/remote-sessions").ChatWorkspaceFileRequest) {
        if (input.action !== "read") throw new Error("unexpected action")
        calls.push({ path: input.path, revision: input.revision })
        return { action: "read" as const, dataBase64: btoa((await read(input.path)).content), path: input.path, updatedAt: 10 }
      },
    } : {}),
    async readCloudChatFile(org: string, sessionId: string, input: { path: string; revision: string }) {
      expect([org, sessionId]).toEqual(["org", "ses_planning"])
      calls.push(input)
      return read(input.path)
    },
    async readCloudChatFileBytes(org: string, sessionId: string, input: { path: string; revision: string }) {
      expect([org, sessionId]).toEqual(["org", "ses_planning"])
      byteCalls.push(input)
      return (sandbox?.bytes ?? noBytes)(input.path)
    },
  }
  const sourceFor = (revision: string | null, access = sandbox?.workspace) => ({
    target: { client, org: "org", sessionId: "ses_planning" },
    workspaceRevision: access ? revision : null,
    binding: { data: revision ? { computerId: sandbox ? sandbox.computerId ?? "managed" : "studio", revision } : { computerId: null, revision: null } },
    ...(sandbox?.refreshed ? { refreshBinding: async () => ({ data: sandbox.refreshed }) } : {}),
  })
  const service = cloudFileService(sourceFor(bound ? "rev_one" : null))
  const target = openTargetFromLocalPath(path)
  if (!target) throw new Error("no target")
  if (service.editable) target.computerRevision = "rev_one"
  let closed = 0
  const queries = new QueryClient()
  const show = (revision: string | null, access = sandbox?.workspace) => act(async () => {
    root.render(<QueryClientProvider client={queries}><PlatformProvider value={createDefaultPlatform()}><TooltipProvider>
      {surface ? <CloudFilePanel files={sourceFor(revision, access)} target={target} workspaceId="member" sessionId="ses_planning" onClose={() => { closed++ }} />
        : <ArtifactPanel readOnly client={cloudFileService(sourceFor(revision))} workspaceId="member" workspaceRoot="" sessionId="ses_planning" onClose={() => { closed++ }}
          tab={{ id: target.id, type: "artifact", label: target.name, preview: target.preview, target }} />}
    </TooltipProvider></PlatformProvider></QueryClientProvider>)
  })
  await show(bound ? "rev_one" : null)
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  const eventually = async (check: () => void) => {
    for (let attempt = 0; ; attempt += 1) {
      try { check(); return }
      catch (error) { if (attempt === 100) throw error }
      await settle()
    }
  }
  await settle()
  const buttons = () => [...host.querySelectorAll("button")].map(button => button.getAttribute("aria-label") ?? button.textContent)
  const press = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)?.click())
  const source = () => host.querySelector("diffs-container")?.shadowRoot?.textContent ?? ""
  return { host, service, calls, byteCalls, settle, press, source, choose: show, eventually, buttons, closed: () => closed, unmount: () => act(async () => { root.unmount(); host.remove() }) }
}

test("the Cloud chat file pane runs a page from a computer with its own stylesheet and script in the shared file panel", async () => {
  const view = await mount("site/index.html", shared)
  await view.eventually(() => expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).toContain("rebeccapurple"))
  expect(view.calls).toEqual([
    { path: "site/index.html", revision: "rev_one" }, { path: "site/style.css", revision: "rev_one" }, { path: "site/script.js", revision: "rev_one" },
  ])
  const frame = view.host.querySelector("iframe")
  expect(frame?.getAttribute("sandbox")).toBe("allow-scripts")
  expect(frame?.getAttribute("srcdoc")).toContain('document.title = "<\\/script><b>ran"')
  expect(frame?.getAttribute("srcdoc")).not.toContain('href="style.css')
  expect(frame?.getAttribute("srcdoc")).toContain("https://example.com/font.css")
  expect(view.host.querySelector('section[data-cloud-file-pane="site/index.html"]')?.getAttribute("aria-label")).toBe("Preview of index.html")
  expect(view.host.textContent).toContain("View only")
  expect(view.buttons()).toEqual(["Preview", "Code", "Reload file", "Artifact actions", "Close artifact"])
  await act(async () => view.host.querySelector<HTMLButtonElement>('[aria-label="Close artifact"]')?.click())
  expect(view.closed()).toBe(1)
  await view.unmount()
})

test("a read-only page or document can be switched to its source as written and back", async () => {
  const view = await mount("site/index.html", shared)
  await view.eventually(() => expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).toContain("rebeccapurple"))
  expect(view.host.querySelector('[data-testid="file-view-preview"]')?.getAttribute("aria-pressed")).toBe("true")
  await view.press('[data-testid="file-view-code"]')
  await view.eventually(() => expect(view.source()).toContain('<link rel="stylesheet" href="style.css?v=2">'))
  expect(view.source()).toContain('<script src="./script.js"></script>')
  expect(view.source()).not.toContain("rebeccapurple")
  expect(view.host.querySelector("iframe")).toBeNull()
  expect(view.host.querySelector("diffs-container")?.shadowRoot?.querySelector("[contenteditable='true'], textarea")).toBeNull()
  expect(view.host.querySelector('[data-testid="file-view-code"]')?.getAttribute("aria-pressed")).toBe("true")
  await view.press('[data-testid="file-view-preview"]')
  await view.eventually(() => expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).toContain("rebeccapurple"))
  expect(view.host.querySelector("[data-artifact-code-view]")).toBeNull()
  expect(view.calls.length).toBe(3)
  await view.unmount()
  const notes = await mount("notes.md", shared)
  await notes.eventually(() => expect(notes.host.querySelector(".markdown-content")?.textContent).toContain("Plan"))
  await notes.press('[data-testid="file-view-code"]')
  await notes.eventually(() => expect(notes.source()).toContain("# Plan"))
  expect(notes.host.querySelector(".markdown-content")).toBeNull()
  await notes.unmount()
  const text = await mount("notes.txt", shared)
  await text.eventually(() => expect(text.host.querySelector("pre")?.textContent).toBe("plain notes"))
  expect(text.host.querySelector('[data-testid^="file-view-"]')).toBeNull()
  await text.unmount()
})

test("Reload file reads the file and its page files again and shows what is on the computer now", async () => {
  const disk = { ...files }
  const current = async (path: string) => {
    const content = disk[path]
    if (content === undefined) throw missing()
    return { path: `/shared/${path}`, content }
  }
  const view = await mount("site/index.html", current)
  await view.eventually(() => expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).toContain("rebeccapurple"))
  disk["site/style.css"] = "h1 { color: teal }"
  await view.press('[aria-label="Reload file"]')
  await view.eventually(() => expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).toContain("teal"))
  expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).not.toContain("rebeccapurple")
  expect(view.calls.map(call => call.path)).toEqual(["site/index.html", "site/style.css", "site/script.js", "site/index.html", "site/style.css", "site/script.js"])
  await view.eventually(() => expect(view.host.querySelector<HTMLButtonElement>('[aria-label="Reload file"]')?.disabled).toBe(false))
  await view.press('[data-testid="file-view-code"]')
  await view.eventually(() => expect(view.source()).toContain("<h1>Lumen</h1>"))
  disk["site/index.html"] = "<h1>Aurora</h1>"
  await view.press('[aria-label="Reload file"]')
  await view.eventually(() => expect(view.source()).toContain("<h1>Aurora</h1>"))
  expect(view.source()).not.toContain("Lumen")
  await view.unmount()
  const text = await mount("notes.txt", current)
  await text.eventually(() => expect(text.host.querySelector("pre")?.textContent).toBe("plain notes"))
  disk["notes.txt"] = "newer notes"
  await text.press('[aria-label="Reload file"]')
  await text.eventually(() => expect(text.host.querySelector("pre")?.textContent).toBe("newer notes"))
  expect(text.calls).toEqual([{ path: "notes.txt", revision: "rev_one" }, { path: "notes.txt", revision: "rev_one" }])
  delete disk["notes.txt"]
  await text.press('[aria-label="Reload file"]')
  await text.eventually(() => expect(text.host.textContent).toContain("That path does not exist on this computer."))
  await text.unmount()
})

test("the shared panel without runPages shows the page from a computer exactly as written, with one read", async () => {
  const view = await mount("site/index.html", shared, true, false)
  await view.eventually(() => expect(view.host.querySelector("iframe")?.getAttribute("srcdoc")).toBe(page))
  await view.settle()
  expect(view.host.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts")
  expect(view.calls).toEqual([{ path: "site/index.html", revision: "rev_one" }])
  await view.unmount()
})

test("files from a computer can be read but not edited, and no file list is offered", async () => {
  const text = await mount("notes.txt", shared)
  await text.eventually(() => expect(text.host.querySelector("pre")?.textContent).toBe("plain notes"))
  expect(text.host.querySelector("textarea, [contenteditable='true']")).toBeNull()
  expect(text.buttons()).toEqual(["Reload file", "Artifact actions", "Close artifact"])
  expect(text.host.textContent).not.toContain("Saved")
  await text.unmount()
  const markdown = await mount("notes.md", shared)
  await markdown.eventually(() => expect(markdown.host.querySelector(".markdown-content")?.textContent).toContain("Plan"))
  expect(markdown.buttons()).not.toContain("Edit")
  expect(markdown.buttons()).not.toContain("Show workspace files")
  await markdown.unmount()
  const unknown = await mount("Makefile", shared)
  await unknown.eventually(() => expect(unknown.host.querySelector('[data-artifact-code-view="Makefile"]')).not.toBeNull())
  expect(unknown.calls).toEqual([{ path: "Makefile", revision: "rev_one" }])
  expect(unknown.host.textContent).not.toContain("Saved")
  await unknown.unmount()
})

test("the adapter hands text back in the shape the file panel reads, and refuses what a computer cannot serve", async () => {
  const view = await mount("notes.txt", shared)
  const read = await view.service.readWorkspaceFile("member", "notes.txt")
  expect({ path: read.path, content: read.content, bytes: read.bytes }).toEqual({ path: "/shared/notes.txt", content: "plain notes", bytes: 11 })
  const saved = await view.service.downloadWorkspaceFile("member", "notes.txt")
  expect([new TextDecoder().decode(saved.data), saved.contentType, saved.filename]).toEqual(["plain notes", "text/plain;charset=utf-8", "notes.txt"])
  const asked = view.calls.length
  await expect(view.service.downloadWorkspaceFile("member", "photo.png")).rejects.toThrow("This file type can’t be opened from this computer yet.")
  await expect(view.service.writeWorkspaceFile("member", { path: "notes.txt", content: "changed" })).rejects.toThrow("Files on a computer can’t be changed from here yet.")
  await expect(view.service.writeWorkspaceBinaryFile("member", { path: "notes.txt", data: new ArrayBuffer(1) })).rejects.toThrow("Files on a computer can’t be changed from here yet.")
  expect(view.calls.length).toBe(asked)
  expect(view.service.listWorkspaceFiles).toBeUndefined()
  await view.unmount()
  const image = await mount("photo.png", async () => { throw new Error("must not be called") })
  await image.eventually(() => expect(image.host.textContent).toContain("This file type can’t be opened from this computer yet."))
  expect(image.calls).toEqual([])
  expect(image.byteCalls).toEqual([])
  await image.unmount()
})

test("a missing file and a chat with no Computer say what to do instead of showing an error code", async () => {
  const gone = await mount("gone.txt", async () => { throw missing() })
  await gone.eventually(() => expect(gone.host.textContent).toContain("That path does not exist on this computer."))
  expect(gone.host.textContent).not.toContain("computer_call_failed")
  expect(gone.calls).toEqual([{ path: "gone.txt", revision: "rev_one" }])
  expect(gone.host.querySelector("iframe")).toBeNull()
  await gone.unmount()
  const coded = await mount("gone.txt", async () => { throw new DenApiError(400, "invalid_cloud_chat_request", "invalid_cloud_chat_request") })
  await coded.eventually(() => expect(coded.host.textContent).toContain("Couldn’t open this file from the computer. Try again."))
  expect(coded.host.textContent).not.toContain("invalid_cloud_chat_request")
  await coded.unmount()
  const unbound = await mount("notes.txt", shared, false)
  await unbound.eventually(() => expect(unbound.host.textContent).toContain("Choose a computer for this chat to open its files."))
  expect(unbound.calls).toEqual([])
  await unbound.choose("rev_one")
  await unbound.eventually(() => expect(unbound.host.querySelector("pre")?.textContent).toBe("plain notes"))
  await unbound.choose("rev_two")
  await unbound.eventually(() => expect(unbound.calls).toEqual([{ path: "notes.txt", revision: "rev_one" }, { path: "notes.txt", revision: "rev_two" }]))
  await unbound.unmount()
})

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4,
  0x89, 0, 0, 0, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0d, 0x0a, 0x2d, 0xb4, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
const pptxType = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const deck = async () => new Uint8Array(await buildZip([
  { name: "ppt/presentation.xml", data: utf8Bytes(`<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`) },
  { name: "ppt/_rels/presentation.xml.rels", data: utf8Bytes('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>') },
  { name: "ppt/slides/slide1.xml", data: utf8Bytes(`<p:sld ${ns}><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="762000" y="762000"/><a:ext cx="9000000" cy="900000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="4000" b="1"/><a:t>Quarterly review</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="762000" y="2400000"/><a:ext cx="6000000" cy="1800000"/></a:xfrm><a:prstGeom prst="roundRect"/></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2000"/><a:t>Made in the Cloud sandbox</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`) },
]))
const sandboxFiles = async (): Promise<Bytes> => {
  const stored: Record<string, { data: Uint8Array; contentType: string }> = {
    "deck/q3.pptx": { data: await deck(), contentType: pptxType },
    "chart.png": { data: png, contentType: "image/png" },
    "notes.txt": { data: new TextEncoder().encode("sandbox notes"), contentType: "text/plain" },
    "blob.txt": { data: new Uint8Array([0xff, 0xfe, 0x00]), contentType: "text/plain" },
    "long.txt": { data: new Uint8Array(1024 * 1024 + 1).fill(97), contentType: "text/plain" },
  }
  return async (path) => {
    const file = stored[path]
    if (!file) throw new DenApiError(409, "file_not_found", "That file is not in the Cloud sandbox.")
    return { data: new Uint8Array(file.data).buffer, contentType: file.contentType }
  }
}
const never = async () => { throw new Error("the text route must not be used for the Cloud sandbox") }

test("the adapter maps Cloud sandbox bytes to downloadWorkspaceFile for any file type and reads text from the same bytes", async () => {
  const view = await mount("notes.txt", never, true, true, { bytes: await sandboxFiles() })
  await view.eventually(() => expect(view.host.querySelector("pre")?.textContent).toBe("sandbox notes"))
  const saved = await view.service.downloadWorkspaceFile("member", "deck/q3.pptx")
  expect([new Uint8Array(saved.data), saved.contentType, saved.filename]).toEqual([await deck(), pptxType, "q3.pptx"])
  const image = await view.service.downloadWorkspaceFile("member", "chart.png")
  expect([new Uint8Array(image.data), image.contentType, image.filename]).toEqual([png, "image/png", "chart.png"])
  const read = await view.service.readWorkspaceFile("member", "notes.txt")
  expect({ path: read.path, content: read.content, bytes: read.bytes }).toEqual({ path: "notes.txt", content: "sandbox notes", bytes: 13 })
  await expect(view.service.readWorkspaceFile("member", "blob.txt")).rejects.toThrow("This file isn’t text, so it can’t be shown here. Download it instead.")
  await expect(view.service.readWorkspaceFile("member", "long.txt")).rejects.toThrow("This file is too large to show here. Download it instead.")
  expect((await view.service.downloadWorkspaceFile("member", "long.txt")).data.byteLength).toBe(1024 * 1024 + 1)
  await expect(view.service.downloadWorkspaceFile("member", "gone.pdf")).rejects.toThrow("That file is not in the Cloud sandbox.")
  await expect(view.service.writeWorkspaceBinaryFile("member", { path: "deck/q3.pptx", data: new ArrayBuffer(1) })).rejects.toThrow("Files on a computer can’t be changed from here yet.")
  expect(view.calls).toEqual([])
  expect(view.byteCalls.every(call => call.revision === "rev_one")).toBe(true)
  await view.unmount()
})

test("the shared panel renders a PowerPoint file and an image from the Cloud sandbox view-only through the Cloud adapter", async () => {
  const bytes = await sandboxFiles()
  const view = await mount("deck/q3.pptx", never, true, true, { bytes })
  await view.eventually(() => expect(view.host.querySelector('[data-pptx-slide="1"]')?.textContent).toContain("Quarterly review"))
  expect(view.host.textContent).toContain("Made in the Cloud sandbox")
  expect(view.byteCalls).toEqual([{ path: "deck/q3.pptx", revision: "rev_one" }])
  expect(view.calls).toEqual([])
  expect(view.buttons()).not.toContain("Edit")
  expect(view.buttons()).toContain("Reload file")
  expect(view.host.querySelector("textarea, [contenteditable='true']")).toBeNull()
  expect(view.host.querySelector('section[data-cloud-file-pane="deck/q3.pptx"]')?.getAttribute("aria-label")).toBe("Preview of q3.pptx")
  await view.unmount()
  const image = await mount("chart.png", never, true, true, { bytes })
  await image.eventually(() => expect(image.host.querySelector("img")?.getAttribute("src")).toMatch(/^blob:/))
  expect(image.byteCalls).toEqual([{ path: "chart.png", revision: "rev_one" }])
  await image.unmount()
  const large = await mount("huge.pptx", never, true, true, { bytes: async () => { throw new DenApiError(409, "file_too_large", "This file is too large to open here. Files up to 12 MB can be opened.") } })
  await large.eventually(() => expect(large.host.textContent).toContain("This file is too large to open here. Files up to 12 MB can be opened."))
  expect(large.host.textContent).not.toContain("file_too_large")
  await large.unmount()
})

test("a registered Desktop GIF opens in the file panel and downloads with the original bytes", async () => {
  const gif = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="), c => c.charCodeAt(0))
  const view = await mount("/shared/animation.gif", never, true, true, {
    computerId: "rdv_00000000000000000000000001", bytes: async () => ({ data: gif.buffer, contentType: "image/gif" }),
  })
  await view.eventually(() => expect(view.host.querySelector("img")?.getAttribute("src")).toMatch(/^blob:/))
  expect(view.byteCalls).toEqual([{ path: "/shared/animation.gif", revision: "rev_one" }])
  const saved = await view.service.downloadWorkspaceFile("member", "/shared/animation.gif")
  expect([new Uint8Array(saved.data), saved.contentType, saved.filename]).toEqual([gif, "image/gif", "animation.gif"])
  expect(view.calls).toEqual([])
  await view.unmount()
})

test("a file opened right after the chat defaulted to the Cloud sandbox uses the refreshed selection, and local test computers still refuse bytes", async () => {
  const bytes = await sandboxFiles()
  const view = await mount("chart.png", never, false, true, { bytes, refreshed: { computerId: "managed", revision: "rev_default" } })
  await view.eventually(() => expect(view.host.querySelector("img")?.getAttribute("src")).toMatch(/^blob:/))
  expect(view.byteCalls).toEqual([{ path: "chart.png", revision: "rev_default" }])
  await view.unmount()
  const studio = await mount("notes.txt", shared)
  await studio.eventually(() => expect(studio.host.querySelector("pre")?.textContent).toBe("plain notes"))
  await expect(studio.service.downloadWorkspaceFile("member", "deck/q3.pptx")).rejects.toThrow("This file type can’t be opened from this computer yet.")
  expect(studio.byteCalls).toEqual([])
  await studio.unmount()
})

test("a saved Web selection alone cannot browse, search or edit the working folder", async () => {
  const computerId = "sandbox_" + "a".repeat(64)
  const client = {
    readCloudChatFile: async () => { throw new Error("unexpected read") },
    readCloudChatFileBytes: async () => ({ data: new TextEncoder().encode("shared").buffer, contentType: "text/plain" }),
    cloudWorkspaceFile: async () => { throw new Error("unexpected workspace access") },
  }
  for (const workspaceRevision of [undefined, null, "old"]) {
    const service = cloudFileService({
      target: { org: "org", sessionId: "ses_example", client },
      binding: { data: { computerId, revision: "current" } }, workspaceRevision,
    })
    expect(service.editable).toBeFalsy()
    expect(service.listWorkspaceFiles).toBeUndefined()
    await expect(service.writeWorkspaceFile("member", { path: "notes.md", content: "changed", baseUpdatedAt: 10 })).rejects.toThrow("can’t be changed")
    expect((await service.readWorkspaceFile("member", "notes.md")).content).toBe("shared")
  }
})

test("an existing Web computer lists files and saves the exact revision and bytes opened", async () => {
  const requests: unknown[] = []
  const service = cloudFileService({
    target: { org: "org", sessionId: "ses_example", client: {
      readCloudChatFile: async () => { throw new Error("unexpected fallback") },
      readCloudChatFileBytes: async () => { throw new Error("unexpected fallback") },
      cloudWorkspaceFile: async (org, session, input) => {
        expect([org, session, input.revision]).toEqual(["org", "ses_example", "selected"])
        if (input.action === "copy") throw new Error("unexpected copy")
        requests.push(input)
        if (input.action === "list") return { action: "list", items: [], total: 0, truncated: false }
        if (input.action === "read") return { action: "read", dataBase64: btoa("Hello"), path: input.path, updatedAt: 40 }
        return { action: "save", ok: true, path: input.path, updatedAt: 41, bytes: 5 }
      },
    } },
    binding: { data: { computerId: "sandbox_" + "b".repeat(64), revision: "selected" } },
    workspaceRevision: "selected",
  })
  expect(service.editable).toBe(true)
  expect(service.listWorkspaceFiles).toBeFunction()
  await service.listWorkspaceFiles?.("member")
  const file = await service.readWorkspaceFile("member", "notes.md")
  expect(file.content).toBe("Hello")
  await service.writeWorkspaceFile("member", { path: "notes.md", content: "Café", baseUpdatedAt: file.updatedAt })
  await service.writeWorkspaceBinaryFile("member", { path: "book.xlsx", data: new Uint8Array([0, 255]).buffer, baseUpdatedAt: 50 })
  await expect(service.writeWorkspaceFile("member", { path: "notes.md", content: "changed" })).rejects.toThrow("Reopen")
  expect(requests).toEqual([
    { action: "list", revision: "selected" },
    { action: "read", revision: "selected", path: "notes.md" },
    { action: "save", revision: "selected", path: "notes.md", dataBase64: "Q2Fmw6k=", baseUpdatedAt: 40 },
    { action: "save", revision: "selected", path: "book.xlsx", dataBase64: "AP8=", baseUpdatedAt: 50 },
  ])
})

test("catalog file names and tab identities are literal and selection-specific", async () => {
  const { openTargetFromWorkspaceFile } = await import("../src/react-app/domains/session/artifacts/open-target")
  const paths = ["a.md", "workspaces/alpha/a.md", "workspace/ws_demo/a.md", "reports/A.md", "reports/a.md", "README"]
  const tabs = paths.map(path => openTargetFromWorkspaceFile(path, { computerRevision: "first" }))
  expect(tabs.map(tab => tab?.value)).toEqual(paths)
  expect(new Set(tabs.map(tab => tab?.id)).size).toBe(paths.length)
  expect(openTargetFromWorkspaceFile("a.md", { computerRevision: "next" })?.id).not.toBe(tabs[0]?.id)
})

test("losing Workbot computer access hides the working folder and editing without a selection change", async () => {
  const view = await mount("notes.md", shared, true, true, { bytes: noBytes, workspace: true, computerId: "sandbox_" + "a".repeat(64) })
  try {
    await view.eventually(() => expect(view.buttons()).toContain("Edit"))
    expect(view.buttons()).toContain("Show workspace files")
    await view.choose("rev_one", false)
    await view.eventually(() => expect(view.buttons()).not.toContain("Edit"))
    expect(view.buttons()).not.toContain("Show workspace files")
    expect(view.host.textContent).toContain("View only")
    expect(view.calls).toHaveLength(1)
  } finally {
    await view.unmount()
  }
})

test("Web files offer the working folder and editing, and do not reopen on another selection", async () => {
  const view = await mount("notes.md", shared, true, true, { bytes: noBytes, workspace: true, computerId: "sandbox_" + "a".repeat(64) })
  try {
    await view.eventually(() => expect(view.host.querySelector(".markdown-content")?.textContent).toContain("Plan"))
    expect(view.buttons()).toContain("Edit")
    expect(view.buttons()).toContain("Show workspace files")
    await view.choose("rev_two")
    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain("computer changed")
    expect(view.calls).toEqual([{ path: "notes.md", revision: "rev_one" }])
  } finally {
    await view.unmount()
  }
})
