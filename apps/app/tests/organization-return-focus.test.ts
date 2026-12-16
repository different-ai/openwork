import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, expect, test } from "bun:test"
import { captureChatFocus } from "../src/react-app/infra/organization-return-focus"

const ownsDom = typeof window === "undefined"
if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test/" })
const host = document.createElement("div")
const original = window.location.href
afterEach(() => {
  host.remove()
  window.history.replaceState(null, "", original)
})
afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister()
})

function editor(kind: "start" | "thread") {
  const dock = document.createElement("div")
  dock.setAttribute("data-cloud-" + kind + "-composer", "")
  dock.innerHTML = '<div data-composer-editor contenteditable="true" tabindex="0"></div>'
  host.append(dock)
  return dock.firstElementChild as HTMLElement
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function leaveSettings(kind: "start" | "thread") {
  const href = kind === "thread" ? "/cloud-chats?chat=original" : "/cloud-chats"
  window.history.replaceState(null, "", href)
  document.body.append(host)
  host.replaceChildren()
  editor(kind)
  const menu = document.createElement("button")
  host.append(menu)
  menu.focus()
  const restore = captureChatFocus()
  window.history.replaceState(null, "", "/settings/organization")
  host.replaceChildren()
  restore?.()
  window.history.replaceState(null, "", href)
}

test("a late transcript restores focus to the thread editor, skipping other editables", async () => {
  leaveSettings("thread")
  editor("start")
  await settle()
  expect(document.activeElement === document.body).toBe(true)
  const reply = editor("thread")
  reply.setAttribute("contenteditable", "false")
  reply.textContent = "Unsent reply"
  await settle()
  expect(document.activeElement === document.body).toBe(true)
  reply.setAttribute("contenteditable", "true")
  await settle()
  expect(document.activeElement === reply).toBe(true)
  expect(reply.textContent).toBe("Unsent reply")
  const caret = document.getSelection()
  expect(caret?.isCollapsed).toBe(true)
  expect(caret?.anchorNode === reply).toBe(true)
  expect(caret?.anchorOffset).toBe(reply.childNodes.length)
})

test("the start composer can already be ready when settings closes", async () => {
  leaveSettings("start")
  const start = editor("start")
  await settle()
  expect(document.activeElement === start).toBe(true)
})

test("a pending restore never steals focus from another control", async () => {
  leaveSettings("thread")
  const search = document.createElement("input")
  host.append(search)
  search.focus()
  editor("thread")
  await settle()
  expect(document.activeElement === search).toBe(true)
})

test("a different thread cannot receive a stale focus request", async () => {
  leaveSettings("thread")
  window.history.replaceState(null, "", "/cloud-chats?chat=other")
  editor("thread")
  await settle()
  expect(document.activeElement === document.body).toBe(true)
})
