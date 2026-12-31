import { afterAll, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import * as React from "react"
import { createRoot } from "react-dom/client"

const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
const own = typeof document === "undefined"
if (own) GlobalRegistrator.register()
const { ProgressiveMessageList } = await import("../src/components/chat/progressive-message-list")
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (own) await GlobalRegistrator.unregister()
})

test("composer caret changes leave all three lists idle and selections refresh only the affected pane", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  const raf = spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
    frames.set(++id, callback)
    return id
  })
  const flush = () => {
    const batch = [...frames.values()]
    frames.clear()
    batch.forEach(callback => callback(0))
    return batch.length
  }
  const selection = document.getSelection()!
  const select = (node: Node, length: number) => {
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, length)
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event("selectionchange"))
    return flush()
  }
  try {
    await React.act(async () => root.render(<>
      {[0, 1, 2].map(index => <ProgressiveMessageList key={index}
        groups={["reply"]} getGroupKey={key => key} getMessageIds={key => [key]}
        viewport={{ sessionKey: String(index), scrollRef: { current: host }, historyComplete: true, stickyBottom: () => false }}
        renderGroup={key => <button aria-controls={"menu-" + index}>{key}</button>} />)}
      <div id="menu-1"><input /></div>
      <div contentEditable suppressContentEditableWarning>draft</div>
    </>))
    flush()
    const editor = host.querySelector("[contenteditable]")!
    const replies = host.querySelectorAll("button")
    expect(replies.length).toBe(3)
    editor.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
    expect(flush()).toBe(0)
    expect(select(editor.firstChild!, 0)).toBe(0)
    expect(select(editor.firstChild!, 3)).toBe(0)
    expect(select(replies[0].firstChild!, 2)).toBe(1)
    expect(select(replies[1].firstChild!, 1)).toBe(2)
    expect(select(editor.firstChild!, 0)).toBe(1)
    expect(select(editor.firstChild!, 0)).toBe(0)
    host.querySelector("input")!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
    expect(flush()).toBe(1)
    replies[2].dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    expect(flush()).toBe(1)
  } finally {
    await React.act(async () => root.unmount())
    raf.mockRestore()
    host.remove()
    selection.removeAllRanges()
  }
})
