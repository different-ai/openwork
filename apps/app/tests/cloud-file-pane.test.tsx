import { afterAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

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
const { DenApiError } = await import("../src/app/lib/den")
const { openTargetFromLocalPath } = await import("../src/react-app/domains/session/artifacts/resolve-open-target")
const { CloudFilePane } = await import("../src/react-app/domains/session/remote-threads/cloud-file-pane")
const { runnablePage } = await import("../src/react-app/domains/session/remote-threads/cloud-page")

const page = `<!DOCTYPE html><html><head><title>Lumen</title>
<link rel="stylesheet" href="style.css?v=2"><link rel="stylesheet" href="https://example.com/font.css"><link rel="icon" href="icon.png">
</head><body><h1>Lumen</h1><script src="./script.js"></script><script src="//cdn.example.com/lib.js"></script><script>window.inline = 1</script></body></html>`
const files: Record<string, string> = {
  "/shared/site/index.html": page,
  "/shared/site/style.css": "h1 { color: rebeccapurple }",
  "/shared/site/script.js": 'document.title = "</script><b>ran"',
}

test("a page's own stylesheet and script are inlined, and everything else is left alone", async () => {
  const asked: string[] = []
  const html = await runnablePage(page, "/shared/site/index.html", async path => {
    asked.push(path)
    const text = files[path.replace("/./", "/")]
    if (text === undefined) throw new Error("missing")
    return text
  })
  expect(asked.sort()).toEqual(["/shared/site/./script.js", "/shared/site/style.css"])
  const result = new DOMParser().parseFromString(html, "text/html")
  expect(result.querySelector("style")?.textContent).toBe(files["/shared/site/style.css"])
  expect([...result.querySelectorAll("link")].map(link => link.getAttribute("href"))).toEqual(["https://example.com/font.css", "icon.png"])
  expect([...result.querySelectorAll("script")].map(script => script.getAttribute("src"))).toEqual([null, "//cdn.example.com/lib.js", null])
  expect(html).toContain('document.title = "<\\/script><b>ran"')
  expect(html).not.toContain('"</script><b>ran"')
  expect(result.querySelector("b")).toBeNull()
})

test("a page with nothing to inline, or whose files cannot be read, is shown as written", async () => {
  expect(await runnablePage("<h1>Hi</h1>", "index.html", async () => { throw new Error("unused") })).toBe("<h1>Hi</h1>")
  expect(await runnablePage(page, "index.html", async () => { throw new Error("offline") })).toBe(page)
})

async function mount(path: string, read: (path: string) => Promise<{ path: string; content: string }>, bound = true) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const calls: { path: string; revision: string }[] = []
  const client = { async readCloudChatFile(org: string, sessionId: string, input: { path: string; revision: string }) {
    expect([org, sessionId]).toEqual(["org", "ses_planning"])
    calls.push(input)
    return read(input.path)
  } }
  const selection = {
    target: { client, org: "org", scope: "member", sessionId: "ses_planning" },
    binding: { data: bound ? { computerId: "studio", revision: "rev_one", label: "Studio", folder: "/shared", approval: "auto" } : { computerId: null, revision: null, label: null, folder: null } },
  }
  const target = openTargetFromLocalPath(path)
  if (!target) throw new Error("no target")
  let closed = 0
  await act(async () => {
    // @ts-expect-error The pane reads only the member's file client and the current selection.
    root.render(<QueryClientProvider client={new QueryClient()}><CloudFilePane selection={selection} target={target} onClose={() => { closed++ }} /></QueryClientProvider>)
  })
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  await settle()
  return { host, calls, settle, closed: () => closed, unmount: () => act(async () => root.unmount()) }
}

test("opening a page shows it running with its own files, names the Computer and can switch to the code", async () => {
  const view = await mount("site/index.html", async path => {
    const full = path.startsWith("/") ? path : `/shared/${path}`
    const content = files[full]
    if (content === undefined) throw new DenApiError(409, "computer_call_failed", "That path does not exist on this computer.")
    return { path: full, content }
  })
  await view.settle()
  expect(view.calls).toEqual([
    { path: "site/index.html", revision: "rev_one" }, { path: "/shared/site/style.css", revision: "rev_one" }, { path: "/shared/site/./script.js", revision: "rev_one" },
  ])
  const frame = view.host.querySelector("iframe")
  expect(frame?.getAttribute("sandbox")).toBe("allow-scripts")
  expect(frame?.getAttribute("srcdoc")).toContain("rebeccapurple")
  expect(view.host.textContent).toContain("index.html")
  expect(view.host.textContent).toContain("on Studio")
  expect([...view.host.querySelectorAll("button")].map(button => button.textContent || button.getAttribute("aria-label"))).toEqual(["Preview", "Code", "Reload file", "Close preview"])
  await act(async () => view.host.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')?.click())
  expect(view.closed()).toBe(1)
  await view.unmount()
})

test("a missing file and a chat with no Computer say what to do instead of showing an error code", async () => {
  const missing = await mount("gone.txt", async () => { throw new DenApiError(409, "computer_call_failed", "That path does not exist on this computer.") })
  expect(missing.host.textContent).toContain("That path does not exist on this computer.")
  expect(missing.host.querySelector("iframe")).toBeNull()
  await missing.unmount()
  const coded = await mount("gone.txt", async () => { throw new DenApiError(400, "invalid_cloud_chat_request", "invalid_cloud_chat_request") })
  expect(coded.host.textContent).toContain("Couldn’t open this file from the computer. Try again.")
  expect(coded.host.textContent).not.toContain("invalid_cloud_chat_request")
  await coded.unmount()
  const unbound = await mount("notes.txt", async () => { throw new Error("must not be called") }, false)
  expect(unbound.calls).toEqual([])
  expect(unbound.host.textContent).toContain("Choose a computer for this chat to open its files.")
  await unbound.unmount()
})
