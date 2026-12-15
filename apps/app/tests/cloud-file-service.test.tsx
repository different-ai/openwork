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

async function mount(path: string, read: (path: string) => Promise<{ path: string; content: string }>, bound = true, surface = true) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const calls: { path: string; revision: string }[] = []
  const client = { async readCloudChatFile(org: string, sessionId: string, input: { path: string; revision: string }) {
    expect([org, sessionId]).toEqual(["org", "ses_planning"])
    calls.push(input)
    return read(input.path)
  } }
  const sourceFor = (revision: string | null) => ({
    target: { client, org: "org", sessionId: "ses_planning" },
    binding: { data: revision ? { computerId: "studio", revision } : { computerId: null, revision: null } },
  })
  const service = cloudFileService(sourceFor(bound ? "rev_one" : null))
  const target = openTargetFromLocalPath(path)
  if (!target) throw new Error("no target")
  let closed = 0
  const queries = new QueryClient()
  const show = (revision: string | null) => act(async () => {
    root.render(<QueryClientProvider client={queries}><PlatformProvider value={createDefaultPlatform()}><TooltipProvider>
      {surface ? <CloudFilePanel files={sourceFor(revision)} target={target} workspaceId="member" sessionId="ses_planning" onClose={() => { closed++ }} />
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
  return { host, service, calls, settle, press, source, choose: show, eventually, buttons, closed: () => closed, unmount: () => act(async () => { root.unmount(); host.remove() }) }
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
  await expect(view.service.downloadWorkspaceFile("member", "photo.png")).rejects.toThrow("This file type can’t be opened from a computer yet.")
  await expect(view.service.writeWorkspaceFile("member", { path: "notes.txt", content: "changed" })).rejects.toThrow("Files on a computer can’t be changed from here yet.")
  await expect(view.service.writeWorkspaceBinaryFile("member", { path: "notes.txt", data: new ArrayBuffer(1) })).rejects.toThrow("Files on a computer can’t be changed from here yet.")
  expect(view.calls.length).toBe(asked)
  expect(view.service.listWorkspaceFiles).toBeUndefined()
  await view.unmount()
  const image = await mount("photo.png", async () => { throw new Error("must not be called") })
  await image.eventually(() => expect(image.host.textContent).toContain("This file type can’t be opened from a computer yet."))
  expect(image.calls).toEqual([])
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
