import { afterAll, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { connectMedia, permissionKey, preferences, setPreferences } from "../src/react-app/kernel/mcp-app-media"
import type { MediaView } from "../src/components/chat/mcp-app-origin"

GlobalRegistrator.register({ url: "https://host.example/" })
afterAll(() => GlobalRegistrator.unregister())

const identity = { organizationId: "org", principalId: "user" }
test("device choices are independent and scoped to the member, organization and connector", () => {
  const key = permissionKey(identity, "board")
  setPreferences(key, { microphone: "allow", camera: "block" })
  expect(preferences(key)).toEqual({ microphone: "allow", camera: "block" })
  for (const other of [permissionKey(identity, "another"), permissionKey({ ...identity, principalId: "another" }, "board"),
    permissionKey({ ...identity, organizationId: "another" }, "board")]) expect(preferences(other).microphone).not.toBe("allow")
  setPreferences(key, {})
  expect(preferences(key).camera).not.toBe("block")
})

test("undeclared devices fail closed, and a denied request never opens a device", async () => {
  const key = permissionKey(identity, "notes")
  const channel = new MessageChannel()
  const seen: MediaView[] = []
  const close = connectMedia(channel.port1, ["camera"], key, state => {
    if (state?.prompt) { seen.push(state); state.answer("block") }
  })
  try {
    for (const request of [{ id: 1, audio: true }, { id: 2, video: true }, { id: 3, video: true }]) {
      const reply = new Promise(resolve => { channel.port2.onmessage = e => resolve(e.data) })
      channel.port2.postMessage(request)
      expect(await reply).toEqual({ id: request.id })
    }
    expect(seen.map(state => state.prompt)).toEqual([["camera"]])
    expect(preferences(key).camera).toBe("block")
  } finally { close(); channel.port2.close() }
})

test("closing a view during the system prompt releases tracks that arrive late", async () => {
  const key = permissionKey(identity, "meeting")
  const channel = new MessageChannel()
  const started = Promise.withResolvers<void>()
  const result = Promise.withResolvers<unknown>()
  const stopped = Promise.withResolvers<void>()
  Object.defineProperty(window, "MediaStreamTrackProcessor", { configurable: true, value: class {} })
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getUserMedia: () => { started.resolve(); return result.promise },
  } })
  const close = connectMedia(channel.port1, ["microphone"], key, state => state?.answer("once"))
  try {
    channel.port2.postMessage({ id: 1, audio: true })
    await started.promise
    close()
    result.resolve({ getTracks: () => [{ stop: () => stopped.resolve() }] })
    await stopped.promise
    expect(preferences(key).microphone).not.toBe("allow")
  } finally { close(); channel.port2.close() }
})
