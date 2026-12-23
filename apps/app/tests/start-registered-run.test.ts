import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { createDenClient } from "../src/app/lib/den"
import { createRegisteredRunStarter } from "../src/react-app/domains/session/chat/use-start-cloud-run"
import { remoteHelperOrigin } from "../src/react-app/domains/session/remote-threads/remote-helper-navigation"

const api = "https://api.example.test"
const receipt = { commandId: "cmd_test", computerId: "computer-a", workspaceId: null, target: "registered", state: "queued" }
const input = { registered: true, computerId: receipt.computerId, prompt: "  Write a summary.\n" }
const fetch = () => spyOn(globalThis, "fetch")
afterEach(() => mock.restore())

function fixture() {
  const client = createDenClient({ baseUrl: "https://den.example.test", apiBaseUrl: api, token: "fixture-session" })
  const start = createRegisteredRunStarter()
  const scope = `member:${crypto.randomUUID()}`
  const onOpen = mock((key: string) => expect(remoteHelperOrigin(key, scope)?.start.key).toBe(key))
  let current = true
  return {
    client, scope, onOpen,
    run: (turn: Parameters<typeof start>[1] = input) => start({ client, organizationId: "org-test", scope, draftKey: "draft", server: api, isCurrent: () => current, onOpen }, turn),
    changeIdentity: () => { current = false },
  }
}

test("posts only the exact computer, prompt and idempotency key, then opens the remembered command", async () => {
  const f = fixture()
  const request = fetch().mockImplementation(async (url, init) => {
    expect(String(url)).toBe(`${api}/v1/remote-sessions/registered`)
    expect(init).toMatchObject({ method: "POST", redirect: "error" })
    const headers = new Headers(init?.headers)
    expect(headers.get("authorization")).toBe("Bearer fixture-session")
    expect(headers.get("x-openwork-org-id")).toBe("org-test")
    expect(JSON.parse(String(init?.body))).toEqual({ computerId: input.computerId, prompt: input.prompt, idempotencyKey: expect.any(String) })
    return Response.json({ ...receipt, expiresAt: Date.now() + 600_000 })
  })
  await f.run({ ...input, agent: "build", model: { providerId: "openwork", modelId: "not-sent" } })
  expect(request).toHaveBeenCalledTimes(1)
  expect(f.onOpen.mock.calls).toEqual([["command:cmd_test"]])
  expect(remoteHelperOrigin("command:cmd_test", f.scope)?.start).toMatchObject({
    target: "desktop", sessionId: null, computerId: receipt.computerId, workspaceId: receipt.workspaceId,
    ref: { commandId: receipt.commandId }, prompt: input.prompt,
  })
})

test.each([
  { computerId: null }, { computerId: "" }, { computerId: " computer-a " }, { prompt: " \n" },
  { files: [{ name: "notes.txt", mime: "text/plain", data: "YQ==" }] }, { promptContext: "context" }, { agent: "plan" as const },
])("rejects unsupported input before sending (%o)", async (patch) => {
  const f = fixture()
  const request = fetch().mockResolvedValue(Response.json(receipt))
  await expect(f.run({ ...input, ...patch })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  expect(f.onOpen).not.toHaveBeenCalled()
})

test.each([
  { computerId: "computer-b" }, { commandId: " " }, { workspaceId: undefined }, { target: "cloud" }, { state: "accepted" },
])("does not remember or open an invalid receipt (%o)", async (patch) => {
  const f = fixture()
  const request = fetch().mockResolvedValue(Response.json({ ...receipt, ...patch }))
  await expect(f.run()).rejects.toThrow("Couldn’t confirm")
  expect(request).toHaveBeenCalledTimes(1)
  expect(f.onOpen).not.toHaveBeenCalled()
  expect(remoteHelperOrigin("command:cmd_test", f.scope)).toBeNull()
})

test("retries the exact request after an ambiguous response without falling back", async () => {
  const f = fixture()
  const request = fetch().mockImplementationOnce(async () => { throw new Error("Lost response") })
    .mockImplementation(async () => Response.json(receipt))
  await expect(f.run()).rejects.toThrow("Lost response")
  await expect(f.run({ ...input, computerId: null })).rejects.toThrow("Choose a computer")
  expect(f.onOpen).not.toHaveBeenCalled()
  await f.run()
  const bodies = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(bodies[0])
  expect(f.onOpen).toHaveBeenCalledTimes(1)
})

test("a target rejection never sends to any other destination", async () => {
  const f = fixture()
  const request = fetch().mockResolvedValue(Response.json({ error: "offline", message: "Computer offline." }, { status: 409 }))
  await expect(f.run()).rejects.toThrow("Computer offline.")
  expect(request).toHaveBeenCalledTimes(1)
  expect(f.onOpen).not.toHaveBeenCalled()
})

test("does not open an accepted command after the verified identity changed", async () => {
  const f = fixture()
  fetch().mockImplementation(async () => {
    f.changeIdentity()
    return Response.json(receipt)
  })
  await expect(f.run()).rejects.toThrow("account changed")
  expect(f.onOpen).not.toHaveBeenCalled()
  expect(remoteHelperOrigin("command:cmd_test", f.scope)).toBeNull()
})
