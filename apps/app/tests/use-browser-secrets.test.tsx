/** @jsxImportSource react */
import { afterAll, afterEach, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act } from "react"
import type { Root } from "react-dom/client"

const ownedDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" })
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
// Imported after the DOM exists: the query client decides once whether it runs in a browser.
const { createRoot } = await import("react-dom/client")
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query")
const { useBrowserSecretsReport } = await import("../src/react-app/domains/session/panel/use-browser-secrets")

let root: Root | null = null
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__")
  document.body.innerHTML = ""
})
afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister()
})

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
test("the feature is reported to the desktop, and counts as on only once the desktop confirms it", async () => {
  const reports: unknown[] = []
  let confirm = false
  Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: async (command: string, enabled: unknown) => {
    if (command !== "browserSecretsSetEnabled") throw new Error(`Unexpected desktop command in this test: ${command}`)
    reports.push(enabled)
    return enabled === true && confirm
  } })
  const seen: boolean[] = []
  function Probe({ requested }: { requested: boolean }) {
    seen.push(useBrowserSecretsReport(requested))
    return null
  }
  const client = new QueryClient()
  root = createRoot(document.createElement("div"))
  const show = async (requested: boolean) => {
    await act(async () => root?.render(<QueryClientProvider client={client}><Probe requested={requested} /></QueryClientProvider>))
    await settle()
  }

  await show(false)
  expect(reports).toEqual([false])
  expect(seen.at(-1)).toBe(false)

  await show(true)
  expect(reports).toEqual([false, true])
  expect(seen.at(-1)).toBe(false)

  confirm = true
  await show(false)
  await show(true)
  expect(reports).toEqual([false, true, false, true])
  expect(seen.at(-1)).toBe(true)

  await show(false)
  expect(reports).toEqual([false, true, false, true, false])
  expect(seen.at(-1)).toBe(false)
  expect(seen.filter(Boolean).length).toBeGreaterThan(0)
})
