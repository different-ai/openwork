import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, expect, test } from "bun:test"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter, HashRouter, useLocation, useNavigate, type NavigateFunction } from "react-router"
import { organizationReturn } from "../src/react-app/infra/organization-history"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })
const oldAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
afterAll(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", oldAct)
  if (ownsDom) GlobalRegistrator.unregister()
})

for (const [name, Router] of [["browser", BrowserRouter], ["desktop", HashRouter]] as const) {
  test(name + " settings traverses the host once and replaces consumed form input", async () => {
    const start = "/workspace/studio/session/draft"
    window.history.replaceState({ idx: 0 }, "", name === "desktop" ? "/#" + start : start)
    const root = createRoot(document.createElement("div"))
    let navigate: NavigateFunction
    let path = ""
    function Probe() {
      navigate = useNavigate()
      const location = useLocation()
      path = location.pathname + location.search + location.hash
      return null
    }
    const to = async (target: string, replace = false) => act(async () => { await navigate(target, { replace }) })
    const traverse = async (delta: number) => act(async () => {
      await navigate(delta)
      await new Promise(resolve => setTimeout(resolve, 15))
    })
    try {
      await act(async () => root.render(<Router><Probe /></Router>))
      expect(path).toBe(start)
      const index = window.history.state.idx
      const list = "/settings/organization/members/teams"
      const detail = list + "/writers"
      await to(list)
      await to(detail)
      await to(detail + "?tab=agents#limits", true)
      expect(window.history.state.idx).toBe(index + 2)
      expect(path).toBe(detail + "?tab=agents#limits")
      await traverse(-1)
      expect(path).toBe(list)
      await traverse(-1)
      expect(path).toBe(start)
      await traverse(1)
      expect(path).toBe(list)
      const back = organizationReturn({ start, index, depth: 1 }, window.history)
      expect(back).toBe(-1)
      if (typeof back === "number") await traverse(back)
      expect(path).toBe(start)
    } finally {
      await act(async () => root.unmount())
    }
  })
}

test("evicted or interrupted history restores only a known local destination", () => {
  const start = "/cloud-chats?thread=example"
  expect(organizationReturn({ start, index: 2, depth: 124 }, { length: 50, state: { idx: 126 } })).toBe(start)
  expect(organizationReturn({ start, index: 2, depth: 2 }, { length: 5, state: { idx: 3 } })).toBe(start)
  for (const invalid of ["https://other.example.test", "//other.example.test", "/\\other.example.test"]) {
    expect(organizationReturn({ start: invalid, index: 0, depth: 1 }, { length: 1, state: null })).toBe("/session")
  }
})

