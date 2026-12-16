import assert from "node:assert/strict"
import test from "node:test"
import { restorePosition } from "./scroll"

test("history waits for delayed content and stops restoring after the saved offset is reached", () => {
  let resize: (() => void) | undefined
  const original = globalThis.ResizeObserver
  class Observer {
    constructor(readonly callback: () => void) {}
    observe() { resize = this.callback }
    disconnect() { resize = undefined }
  }
  Reflect.set(globalThis, "ResizeObserver", Observer)
  try {
    let available = 0
    let offset = 0
    const node = Object.assign(new EventTarget(), { firstElementChild: {} })
    Object.defineProperty(node, "scrollTop", {
      get: () => offset, set: (top: number) => { offset = Math.min(top, available) },
    })
    const close = restorePosition(node as unknown as HTMLElement, 310, "")
    assert.equal(offset, 0)
    available = 500
    resize?.()
    assert.equal(offset, 310)
    assert.equal(resize, undefined)
    close()
  } finally {
    Reflect.set(globalThis, "ResizeObserver", original)
  }
})
