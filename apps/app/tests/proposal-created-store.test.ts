import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

import { readProposalCreated, writeProposalCreated } from "../src/react-app/domains/automations/proposal-created-store"

const storageKey = "openwork.react.automationProposalCreated.v1"
const key = { organizationId: "org-one", sessionId: "session-one", toolCallId: "call-one" }
let ownsDom = false

beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
})

beforeEach(() => window.localStorage.removeItem(storageKey))
afterAll(async () => {
  window.localStorage.removeItem(storageKey)
  if (ownsDom) await GlobalRegistrator.unregister()
})

function withLocalStorage(get: () => unknown, run: () => void) {
  const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage")
  Object.defineProperty(window, "localStorage", { configurable: true, get })
  try {
    run()
  } finally {
    if (descriptor) Object.defineProperty(window, "localStorage", descriptor)
    else Reflect.deleteProperty(window, "localStorage")
  }
}

test("round-trips only the proposal key and automation ID in localStorage", () => {
  expect(readProposalCreated(key)).toBeNull()
  writeProposalCreated(key, "automation-one")
  expect(readProposalCreated(key)).toBe("automation-one")
  const stored = window.localStorage.getItem(storageKey)
  expect(stored).toBe(JSON.stringify([[["org-one", "session-one", "call-one"], "automation-one"]]))
  window.localStorage.removeItem(storageKey)
  expect(readProposalCreated(key)).toBeNull()
  if (stored === null) throw new Error("Proposal was not persisted")
  window.localStorage.setItem(storageKey, stored)
  expect(readProposalCreated(key)).toBe("automation-one")
})

test("isolates organizations, sessions and calls, including delimiter-like IDs", () => {
  const proposals = [
    key,
    { ...key, organizationId: "org-two" },
    { ...key, sessionId: "session-two" },
    { ...key, toolCallId: "call-two" },
    { ...key, organizationId: "org:one", sessionId: "session" },
    { ...key, organizationId: "org", sessionId: "one:session" },
  ]
  proposals.forEach((proposal, index) => writeProposalCreated(proposal, `automation-${index}`))
  proposals.forEach((proposal, index) => expect(readProposalCreated(proposal)).toBe(`automation-${index}`))
})

test("ignores empty IDs without storing a record or overwriting an existing one", () => {
  const invalidKeys = [
    { ...key, organizationId: "" },
    { ...key, sessionId: "" },
    { ...key, toolCallId: " " },
  ]
  for (const invalidKey of invalidKeys) {
    writeProposalCreated(invalidKey, "automation-one")
    expect(readProposalCreated(invalidKey)).toBeNull()
  }
  expect(window.localStorage.getItem(storageKey)).toBeNull()
  writeProposalCreated(key, "automation-one")
  writeProposalCreated(key, "")
  expect(readProposalCreated(key)).toBe("automation-one")
})

test("keeps the 200 most recently written proposals, refreshing an existing proposal on rewrite", () => {
  const proposal = (index: number) => ({ ...key, toolCallId: `call-${index}` })
  for (let index = 0; index < 200; index++) {
    writeProposalCreated(proposal(index), `automation-${index}`)
  }
  writeProposalCreated(proposal(0), "automation-updated")
  expect(readProposalCreated(proposal(1))).toBe("automation-1")
  writeProposalCreated(proposal(200), "automation-200")
  expect(readProposalCreated(proposal(0))).toBe("automation-updated")
  expect(readProposalCreated(proposal(1))).toBeNull()
  for (let index = 2; index <= 200; index++) {
    expect(readProposalCreated(proposal(index))).toBe(`automation-${index}`)
  }
})

test.each([
  ["corrupt JSON", "{"],
  ["a foreign value", JSON.stringify([[["org-one", "session-one", "call-one"], { name: "Not an ID" }]])],
])("ignores %s and replaces it on the next write", (_description, raw) => {
  window.localStorage.setItem(storageKey, raw)
  expect(readProposalCreated(key)).toBeNull()
  expect(window.localStorage.getItem(storageKey)).toBe(raw)
  writeProposalCreated(key, "automation-replacement")
  expect(readProposalCreated(key)).toBe("automation-replacement")
  expect(window.localStorage.getItem(storageKey)).not.toBe(raw)
})

test("merges a write made by another window after this window last read", () => {
  expect(readProposalCreated(key)).toBeNull()
  window.localStorage.setItem(storageKey, JSON.stringify([[["org-one", "session-one", "other-call"], "automation-other"]]))
  writeProposalCreated(key, "automation-one")
  expect(readProposalCreated(key)).toBe("automation-one")
  expect(readProposalCreated({ ...key, toolCallId: "other-call" })).toBe("automation-other")
})

test("keeps a window copy when storage access is blocked", () => {
  writeProposalCreated(key, "automation-original")
  const next = { ...key, toolCallId: "blocked-call" }
  withLocalStorage(() => { throw new Error("Access denied") }, () => {
    expect(readProposalCreated(key)).toBe("automation-original")
    writeProposalCreated(next, "automation-blocked")
    expect(readProposalCreated(next)).toBe("automation-blocked")
  })
  writeProposalCreated(key, "automation-original")
  expect(readProposalCreated(next)).toBe("automation-blocked")
  expect(window.localStorage.getItem(storageKey)).toContain("automation-blocked")
})

test("remembers a failed write even when full storage is still readable", () => {
  writeProposalCreated(key, "automation-original")
  const storage = window.localStorage
  const fullStorage: Pick<Storage, "getItem" | "setItem"> = {
    getItem: name => storage.getItem(name),
    setItem: () => { throw new Error("Quota exceeded") },
  }
  withLocalStorage(() => fullStorage, () => {
    writeProposalCreated(key, "automation-updated")
    expect(readProposalCreated(key)).toBe("automation-updated")
    expect(storage.getItem(storageKey)).toContain("automation-original")
  })
  writeProposalCreated({ ...key, toolCallId: "new-call" }, "automation-new")
  expect(storage.getItem(storageKey)).toContain("automation-updated")
})

test("remembers writes while storage is missing", () => {
  withLocalStorage(() => undefined, () => {
    writeProposalCreated(key, "automation-without-storage")
    expect(readProposalCreated(key)).toBe("automation-without-storage")
  })
  writeProposalCreated({ ...key, toolCallId: "new-call" }, "automation-new")
  expect(window.localStorage.getItem(storageKey)).toContain("automation-without-storage")
})
