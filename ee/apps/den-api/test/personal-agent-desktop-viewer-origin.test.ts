import assert from "node:assert/strict"
import { test } from "node:test"
import { desktopViewerOriginSchema } from "@openwork/types/den/personal-agents"
import { desktopViewerOrigin } from "../src/personal-agents/desktop-viewer-origin.js"

const fallback = "https://api.example.test/v1"

test("a browser's own Origin header decides where the stream may connect from", () => {
  assert.equal(desktopViewerOrigin({ header: "https://app.example.test", declared: "file://", fallback }), "https://app.example.test")
})

test("the Desktop app's declared origin is used when its request carries no browser Origin", () => {
  // The packaged app's page is a file: Electron reports "file://" and sends it as the stream's Origin.
  assert.equal(desktopViewerOrigin({ header: null, declared: "file://", fallback }), "file://")
  assert.equal(desktopViewerOrigin({ header: "null", declared: "null", fallback }), "null")
  assert.equal(desktopViewerOrigin({ header: null, declared: "http://localhost:5173", fallback }), "http://localhost:5173")
})

test("older clients that declare nothing keep the API origin", () => {
  assert.equal(desktopViewerOrigin({ header: null, declared: undefined, fallback }), "https://api.example.test")
})

test("only http(s) origins or the file origin can be declared", () => {
  for (const origin of ["file://", "null", "https://app.example.test", "http://localhost:5173"]) assert.equal(desktopViewerOriginSchema.safeParse(origin).success, true, origin)
  for (const origin of ["file:///etc/passwd", "https://app.example.test/path", "javascript:alert(1)", "", "chrome-extension://abc"]) assert.equal(desktopViewerOriginSchema.safeParse(origin).success, false, origin)
})
