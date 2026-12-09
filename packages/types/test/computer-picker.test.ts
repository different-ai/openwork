import assert from "node:assert/strict"
import { test } from "node:test"
import {
  COMPUTER_RECENT_ACTIVITY_MS,
  LOCAL_SANDBOX_ID,
  pickerComputerSchema,
  sessionComputerSelectRequestSchema,
  sessionComputerSelectResponseSchema,
  sessionComputerStateSchema,
} from "@openwork/types/computer-picker"

const desktop = {
  id: "studio-mac",
  name: "Studio Mac",
  kind: "desktop",
  provider: "openwork_desktop",
  host: null,
  platform: "darwin",
  online: true,
  lastActiveAt: "2026-11-26T18:00:00Z",
  lastInteractedAt: null,
  selectable: true,
  unavailableReason: null,
}
const state = { status: "enabled", computers: [desktop], selectedId: desktop.id, lockedReason: null }

const codedDesktop = { ...desktop, selectable: false, unavailableReason: "Studio Mac is offline.", unavailableCode: "offline" }
const codedState = { ...state, computers: [codedDesktop], lockedReason: "OpenWork Sandbox is on.", lockedCode: "local_sandbox" }

test("the picker accepts a session state from an older server without codes", () => {
  assert.deepEqual(sessionComputerStateSchema.parse(state), state)
})

test("the picker round-trips unavailable and lock codes", () => {
  assert.deepEqual(sessionComputerStateSchema.parse(codedState), codedState)
})

test("the picker treats unknown codes as null and preserves their reasons and the rest of the state", () => {
  assert.deepEqual(sessionComputerStateSchema.parse({
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: "future_refusal" }],
    lockedCode: "future_lock",
  }), {
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: null }],
    lockedCode: null,
  })
})

test("the picker round-trips explicit null codes", () => {
  const uncodedState = { ...state, computers: [{ ...desktop, unavailableCode: null }], lockedCode: null }
  assert.deepEqual(sessionComputerStateSchema.parse(uncodedState), uncodedState)
})

test("the picker treats wrong-type codes as null and preserves the rest of the state", () => {
  assert.deepEqual(sessionComputerStateSchema.parse({
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: 42 }],
    lockedCode: ["local_sandbox"],
  }), {
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: null }],
    lockedCode: null,
  })
})

test("computer selection requires a nonempty id and rejects extra fields", () => {
  const request = { computerId: desktop.id }
  assert.deepEqual(sessionComputerSelectRequestSchema.parse(request), request)
  assert.equal(sessionComputerSelectRequestSchema.safeParse({ ...request, extra: true }).success, false)
  assert.equal(sessionComputerSelectRequestSchema.safeParse({ computerId: "" }).success, false)
})

test("the selection response carries the resulting state, outcome and message", () => {
  const response = { ...state, selected: true, message: "This chat runs on Studio Mac." }
  assert.deepEqual(sessionComputerSelectResponseSchema.parse(response), response)
})

test("computers are recently active for three days", () => {
  assert.equal(COMPUTER_RECENT_ACTIVITY_MS, 3 * 24 * 60 * 60 * 1000)
})

test("the picker accepts microsandbox as the local sandbox provider", () => {
  const sandbox = {
    ...desktop,
    id: LOCAL_SANDBOX_ID,
    name: "Scratch VM",
    kind: "local_sandbox",
    provider: "microsandbox",
    host: desktop.name,
  }
  assert.deepEqual(pickerComputerSchema.parse(sandbox), sandbox)
})
