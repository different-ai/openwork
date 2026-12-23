import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

import * as den from "../src/app/lib/den"
import { loadCloudChat, warmCloudChat } from "../src/react-app/domains/session/remote-threads/cloud-chat-open"
import {
  clearCloudChats,
  forgetCloudChat,
  peekCloudChat,
  type CloudChatAddress,
} from "../src/react-app/domains/session/remote-threads/cloud-chat-snapshots"
import { cloudSessionDraftScope } from "../src/react-app/domains/session/sync/draft-store"
import { publishVerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })

afterEach(() => {
  publishVerifiedDenIdentity(null)
  clearCloudChats()
  mock.restore()
})

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister()
})

const org = "org_open_test"
const firstChat = "ses_firstchat000000000"
const secondChat = "ses_secondchat00000000"
const unavailable = {
  kind: "error",
  code: "cloud_unavailable",
  retryable: false,
  message: "This chat isn’t available.",
}

function signIn(principalId: string, sessionId = firstChat): CloudChatAddress {
  const identity = { organizationId: org, principalId }
  const scope = cloudSessionDraftScope(identity)
  if (!scope) throw new Error("Expected a verified test identity")
  publishVerifiedDenIdentity(identity)
  return { org, scope, sessionId }
}

function fixture() {
  spyOn(den, "readDenSettings").mockReturnValue({
    baseUrl: "http://localhost",
    apiBaseUrl: "http://localhost",
    activeOrgId: org,
    activeOrgSlug: null,
    activeOrgName: null,
    authToken: "cloud-open-test-token",
  })
  const address = signIn("member_first")
  const remoteSessionAction = mock<den.DenClient["remoteSessionAction"]>(async () => {
    throw new Error("Unexpected transcript read")
  })
  return { address, client: { remoteSessionAction }, remoteSessionAction }
}

function reply(sessionId: string, text: string) {
  return {
    target: "cloud",
    sessionId,
    title: null,
    messages: [{ id: `msg_${sessionId}`, role: "assistant", text }],
    nextCursor: "earlier",
  }
}

function pageWith(text: string) {
  return {
    kind: "page",
    page: { title: null, nextCursor: "earlier", messages: [{ role: "assistant", text }] },
  }
}

function deferredResponse() {
  return Promise.withResolvers<unknown>()
}

function withoutRejection<T>(promise: Promise<T>) {
  return promise.catch(() => null)
}

test("a warm request and concurrent consumers share one read; the next open still refreshes", async () => {
  const { address, client, remoteSessionAction } = fixture()
  const first = deferredResponse()
  remoteSessionAction.mockImplementationOnce(() => first.promise)

  warmCloudChat(client, address)
  const left = loadCloudChat(client, address)
  const right = loadCloudChat(client, { ...address })
  first.resolve(reply(firstChat, "Shared transcript"))

  expect(await left).toMatchObject(pageWith("Shared transcript"))
  expect(await right).toMatchObject(pageWith("Shared transcript"))
  expect(remoteSessionAction).toHaveBeenCalledTimes(1)
  expect(remoteSessionAction.mock.calls[0]?.slice(0, 3)).toEqual([
    org, "read", { sessionId: firstChat, cloudChat: true, from: "end", limit: 30 },
  ])
  expect(peekCloudChat(address)?.page.messages[0]?.text).toBe("Shared transcript")

  remoteSessionAction.mockResolvedValueOnce(reply(firstChat, "Refreshed transcript"))
  expect(await loadCloudChat(client, address)).toMatchObject(pageWith("Refreshed transcript"))
  expect(remoteSessionAction).toHaveBeenCalledTimes(2)
})

test("aborting one consumer does not return the page to it or cancel another consumer", async () => {
  const { address, client, remoteSessionAction } = fixture()
  const response = deferredResponse()
  const controller = new AbortController()
  const started = Promise.withResolvers<void>()
  remoteSessionAction.mockImplementationOnce(async (_org, _action, _body, signal) => {
    started.resolve()
    const payload = await response.promise
    signal?.throwIfAborted()
    return payload
  })

  const aborted = withoutRejection(loadCloudChat(client, address, controller.signal))
  const live = loadCloudChat(client, address)
  await started.promise
  controller.abort()
  response.resolve(reply(firstChat, "Still live"))

  expect((await aborted)?.kind).not.toBe("page")
  expect(await live).toMatchObject(pageWith("Still live"))
  expect(remoteSessionAction).toHaveBeenCalledTimes(1)
  expect(peekCloudChat(address)?.page.messages[0]?.text).toBe("Still live")
})

test("a new verified member in the same org cannot see or join the old member's read", async () => {
  const { address, client, remoteSessionAction } = fixture()
  remoteSessionAction.mockResolvedValueOnce(reply(firstChat, "Old snapshot"))
  expect(await loadCloudChat(client, address)).toMatchObject(pageWith("Old snapshot"))

  const delayed = deferredResponse()
  const started = Promise.withResolvers<void>()
  remoteSessionAction.mockImplementationOnce(() => {
    started.resolve()
    return delayed.promise
  })
  const stale = withoutRejection(loadCloudChat(client, address))
  await started.promise

  const nextAddress = signIn("member_second")
  expect(peekCloudChat(address)).toBeNull()
  expect(peekCloudChat(nextAddress)).toBeNull()
  remoteSessionAction.mockResolvedValueOnce(reply(firstChat, "New member transcript"))
  expect(await loadCloudChat(client, nextAddress)).toMatchObject(pageWith("New member transcript"))

  delayed.resolve(reply(firstChat, "Old member transcript"))
  expect((await stale)?.kind).not.toBe("page")
  expect(peekCloudChat(nextAddress)?.page.messages[0]?.text).toBe("New member transcript")
  expect(peekCloudChat(signIn("member_first"))).toBeNull()
  expect(remoteSessionAction).toHaveBeenCalledTimes(3)
})

test.each([401, 403, 404, 410])("HTTP %i normalizes the denial and purges the warm snapshot", async (status) => {
  const { address, client, remoteSessionAction } = fixture()
  remoteSessionAction.mockResolvedValueOnce(reply(firstChat, "Previously verified"))
  expect(await loadCloudChat(client, address)).toMatchObject(pageWith("Previously verified"))
  expect(peekCloudChat(address)?.page.messages[0]?.text).toBe("Previously verified")

  remoteSessionAction.mockRejectedValueOnce(new den.DenApiError(status, "provider_error", "Internal server detail"))
  expect(await loadCloudChat(client, address)).toEqual(unavailable)
  expect(peekCloudChat(address)).toBeNull()
})

test("a retryable error retains the snapshot but an unknown-session response purges it", async () => {
  const { address, client, remoteSessionAction } = fixture()
  remoteSessionAction.mockResolvedValueOnce(reply(firstChat, "Previously verified"))
  expect(await loadCloudChat(client, address)).toMatchObject(pageWith("Previously verified"))

  remoteSessionAction.mockRejectedValueOnce(new den.DenApiError(503, "unavailable", "Try again"))
  expect(await loadCloudChat(client, address)).toMatchObject({ kind: "error", retryable: true })
  expect(peekCloudChat(address)?.page.messages[0]?.text).toBe("Previously verified")

  remoteSessionAction.mockResolvedValueOnce({ error: "unknown_session", message: "Internal server detail" })
  expect(await loadCloudChat(client, address)).toEqual(unavailable)
  expect(peekCloudChat(address)).toBeNull()
})

test.each(["page", "denial"])("a late %s cannot replace or purge the snapshot after invalidation", async (result) => {
  const { address, client, remoteSessionAction } = fixture()
  const delayed = deferredResponse()
  const started = Promise.withResolvers<void>()
  remoteSessionAction.mockImplementationOnce(() => {
    started.resolve()
    return delayed.promise
  })
  const stale = withoutRejection(loadCloudChat(client, address))
  await started.promise

  forgetCloudChat(address)
  remoteSessionAction.mockResolvedValueOnce(reply(firstChat, "Current epoch"))
  expect(await loadCloudChat(client, address)).toMatchObject(pageWith("Current epoch"))

  if (result === "page") delayed.resolve(reply(firstChat, "Stale epoch"))
  else delayed.reject(new den.DenApiError(403, "forbidden", "Stale epoch"))
  expect((await stale)?.kind).not.toBe("page")
  expect(peekCloudChat(address)?.page.messages[0]?.text).toBe("Current epoch")
  expect(remoteSessionAction).toHaveBeenCalledTimes(2)
})

test("concurrent chat keys stay independent, and a mismatched payload is never delivered", async () => {
  const { address, client, remoteSessionAction } = fixture()
  const other = { ...address, sessionId: secondChat }
  const first = deferredResponse()
  const second = deferredResponse()
  remoteSessionAction.mockImplementation(async (_org, _action, body) => {
    if (body.sessionId === firstChat) return first.promise
    if (body.sessionId === secondChat) return second.promise
    throw new Error("Unexpected transcript address")
  })

  const left = loadCloudChat(client, address)
  const right = loadCloudChat(client, other)
  second.resolve(reply(secondChat, "Second transcript"))
  first.resolve(reply(firstChat, "First transcript"))
  expect(await left).toMatchObject(pageWith("First transcript"))
  expect(await right).toMatchObject(pageWith("Second transcript"))
  expect(remoteSessionAction).toHaveBeenCalledTimes(2)
  expect(peekCloudChat(address)?.page.messages[0]?.text).toBe("First transcript")
  expect(peekCloudChat(other)?.page.messages[0]?.text).toBe("Second transcript")

  remoteSessionAction.mockResolvedValueOnce(reply(secondChat, "Mismatched transcript"))
  expect(await loadCloudChat(client, address)).toMatchObject({ kind: "error" })
  expect(peekCloudChat(address)).toBeNull()
  expect(peekCloudChat(other)?.page.messages[0]?.text).toBe("Second transcript")
})
