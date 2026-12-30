import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { FileUIPart } from "ai"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"

import { readDenSettings, writeDenSettings } from "../src/app/lib/den"
import { CloudCopyDestination, CloudFileChip, type CloudCopyTarget } from "../src/react-app/domains/session/remote-threads/cloud-file-chip"
import { DenAuthContext, publishVerifiedDenIdentity, type VerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "https://web.example/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

const identity = { principalId: "member_fixture", organizationId: "org_fixture" }
const image: FileUIPart = {
  type: "file", filename: "diagram.png", mediaType: "image/png", url: "openwork-cloud-file:ses_fixture/msg_fixture/0",
}
let mounted: { host: HTMLElement; root: Root } | null = null

afterEach(async () => {
  if (mounted) {
    const { host, root } = mounted
    await act(async () => root.unmount())
    host.remove()
    mounted = null
  }
  publishVerifiedDenIdentity(null)
  localStorage.clear()
  mock.restore()
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownsDom) await GlobalRegistrator.unregister()
})

async function render(part: FileUIPart, verifiedIdentity: VerifiedDenIdentity | null, destination: CloudCopyTarget | null = null) {
  const baseUrl = "https://den.example.test"
  writeDenSettings({ baseUrl, apiBaseUrl: baseUrl, authToken: "fixture-session", activeOrgId: identity.organizationId }, { persistBootstrap: false })
  publishVerifiedDenIdentity(verifiedIdentity)
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  mounted = { host, root }
  await act(async () => root.render(
    <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, user: null, verifiedIdentity, error: null, refresh: async () => {} }}>
      <CloudCopyDestination.Provider value={destination}><CloudFileChip part={part} /></CloudCopyDestination.Provider>
    </DenAuthContext.Provider>,
  ))
  const button = host.querySelector<HTMLButtonElement>("button[data-cloud-file-chip]")
  if (!button) throw new Error("Cloud attachment button is missing")
  return { host, root, button }
}

test("uses a normal attachment chip for images and downloads only after a deliberate click", async () => {
  const fetchFile = spyOn(globalThis, "fetch").mockResolvedValue(new Response("test bytes"))
  const createUrl = spyOn(URL, "createObjectURL").mockReturnValue("blob:https://web.example/fixture")
  const revokeUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
  const downloads: string[] = []
  spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download)
  })

  const { host, button } = await render(image, identity)
  expect(host.querySelector("[data-attachment-chip]")?.textContent).toContain("diagram.png")
  expect(host.querySelector("img")).toBeNull()
  expect(button.getAttribute("aria-label")).toBe("Download diagram.png")
  expect(host.querySelector('button[aria-label="Preview diagram.png"]')).not.toBeNull()
  expect(fetchFile).not.toHaveBeenCalled()
  await act(async () => button.click())
  expect(fetchFile).toHaveBeenCalledTimes(1)
  const [url, init] = fetchFile.mock.calls[0] ?? []
  expect(String(url)).toBe(`${readDenSettings().apiBaseUrl}/v1/cloud/chats/ses_fixture/messages/msg_fixture/files/0`)
  const headers = new Headers(init?.headers)
  expect(headers.get("x-openwork-org-id")).toBe(identity.organizationId)
  expect(headers.get("authorization")).toBe("Bearer fixture-session")
  expect(createUrl).toHaveBeenCalledTimes(1)
  expect(downloads).toEqual(["diagram.png"])
  expect(revokeUrl).not.toHaveBeenCalled()
  await new Promise<void>(resolve => window.setTimeout(resolve, 1_000))
  expect(revokeUrl).toHaveBeenCalledWith("blob:https://web.example/fixture")
})

test("a folder file shows its path, keeps the full path on hover and downloads under its own name", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(new Response("test bytes"))
  spyOn(URL, "createObjectURL").mockReturnValue("blob:https://web.example/fixture")
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
  const downloads: string[] = []
  spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download)
  })
  const path = "site/assets/images/marketing/2026/launch/hero-banner.css"
  const { host, button } = await render({ ...image, filename: path, mediaType: "text/css" }, identity)
  const chip = host.querySelector<HTMLElement>("[data-attachment-chip]")
  expect(chip?.title).toBe(path)
  expect(chip?.textContent).toContain("site/…/launch/hero-banner.css")
  expect(button.getAttribute("aria-label")).toBe(`Download ${path}`)
  await act(async () => button.click())
  expect(downloads).toEqual(["hero-banner.css"])
})

test("an explicit image preview fetches and decodes bytes without starting a download", async () => {
  const fetchFile = spyOn(globalThis, "fetch").mockResolvedValue(new Response("test bytes"))
  const createUrl = spyOn(URL, "createObjectURL")
  const readImage = spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
    Object.defineProperty(this, "result", { value: "data:image/png;base64,AA==" })
    this.onload?.(new Event("load") as ProgressEvent<FileReader>)
  })
  const { host } = await render(image, identity)
  const preview = host.querySelector<HTMLButtonElement>('button[aria-label="Preview diagram.png"]')
  expect(preview).not.toBeNull()
  await act(async () => preview?.click())
  expect(fetchFile).toHaveBeenCalledTimes(1)
  expect(createUrl).not.toHaveBeenCalled()
  expect(readImage).toHaveBeenCalledTimes(1)
  expect(readImage.mock.calls[0]?.[0].type).toBe("image/png")
})

test.each([
  [image.url, null],
  [image.url, { ...identity, organizationId: "org_other" }],
  [`${image.url}?url=https://untrusted.example`, identity],
  ["openwork-cloud-file:ses_fixture/msg_fixture/20", identity],
])("does not fetch %s without a valid reference and matching verified identity", async (url, verified) => {
  const fetchFile = spyOn(globalThis, "fetch").mockResolvedValue(new Response("should not be requested"))
  const { host, button } = await render({ ...image, url }, verified)
  expect(button.disabled).toBe(true)
  expect(host.querySelector('button[aria-label="Preview diagram.png"]')).toBeNull()
  expect(host.textContent).toContain(!verified ? "Sign in to download" : verified.organizationId !== identity.organizationId
    ? "Switch to the original organization to download" : "Attachment unavailable")
  await act(async () => button.click())
  expect(fetchFile).not.toHaveBeenCalled()
})

test("unmounting the attachment cancels an active download", async () => {
  const deferred = Promise.withResolvers<Response>()
  const fetchFile = spyOn(globalThis, "fetch").mockReturnValue(deferred.promise)
  const createUrl = spyOn(URL, "createObjectURL")
  const { root, button } = await render(image, identity)
  await act(async () => button.click())
  const signal = fetchFile.mock.calls[0]?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  await act(async () => root.render(null))
  expect(signal?.aborted).toBe(true)
  await act(async () => deferred.resolve(new Response("private bytes")))
  expect(createUrl).not.toHaveBeenCalled()
})

test.each(["account", "credential"])("discards file bytes after a %s switch during download", async (change) => {
  const deferred = Promise.withResolvers<Response>()
  const fetchFile = spyOn(globalThis, "fetch").mockReturnValue(deferred.promise)
  const createUrl = spyOn(URL, "createObjectURL")
  const { button } = await render({ ...image, filename: "notes.txt", mediaType: "text/plain" }, identity)
  await act(async () => { button.click(); button.click() })
  expect(fetchFile).toHaveBeenCalledTimes(1)
  expect(button.getAttribute("aria-busy")).toBe("true")
  expect(button.getAttribute("aria-label")).toBe("Downloading notes.txt")
  await act(async () => {
    if (change === "account") {
      publishVerifiedDenIdentity({ ...identity, principalId: "member_other" })
      publishVerifiedDenIdentity(identity)
    } else {
      writeDenSettings({ ...readDenSettings(), authToken: "new-fixture-session" }, { persistBootstrap: false })
    }
    deferred.resolve(new Response("private bytes"))
  })
  expect(createUrl).not.toHaveBeenCalled()
  expect(button.getAttribute("aria-busy")).toBeNull()
})

const destination = { sessionId: "ses_fixture", org: identity.organizationId, label: "Studio", revision: "rev_a" }

test("copy only sends an attachment reference and displays the shared path after a deliberate click", async () => {
  const path = "/shared/.opencode/openwork/inbox/chat-fixture/diagram.png"
  const fetchFile = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ action: "copy", path, bytes: 20 }))
  const { host } = await render(image, identity, destination)
  const copy = host.querySelector<HTMLButtonElement>('button[aria-label^="Copy to computer"]')
  expect(copy?.title).toContain("Studio")
  expect(fetchFile).not.toHaveBeenCalled()
  await act(async () => copy?.click())
  expect(fetchFile).toHaveBeenCalledTimes(1)
  const [url, init] = fetchFile.mock.calls[0] ?? []
  expect(String(url)).toEndWith("/v1/cloud/chats/ses_fixture/computer/workspace")
  expect(JSON.parse(String(init?.body))).toEqual({ action: "copy", messageId: "msg_fixture", index: 0, revision: "rev_a" })
  expect(host.querySelector('[role="status"] code')?.textContent).toBe(path)
})

test("an attachment rendered in another chat has no computer copy action", async () => {
  const { host } = await render(image, identity, { ...destination, sessionId: "ses_different" })
  expect(host.querySelector('button[aria-label^="Copy to computer"]')).toBeNull()
})
