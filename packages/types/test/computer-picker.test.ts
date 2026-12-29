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
const vmNeedingAccess = {
  ...desktop,
  id: "lab-vm",
  name: "Lab VM",
  kind: "cloud_sandbox",
  provider: "daytona",
  platform: "linux",
  selectable: false,
  unavailableReason: "Lab VM needs approval for whole-computer access.",
  unavailableCode: "computer_not_allowed",
  canAllowAccess: true,
}

test("the picker accepts a session state from an older server without codes, sandbox mode, or access actions", () => {
  assert.deepEqual(sessionComputerStateSchema.parse(state), state)
})

test("legacy checks are read as Ask and only current native modes can be selected", () => {
  assert.equal(pickerComputerSchema.parse({ ...desktop, native: true, accessMode: "reads" }).accessMode, "ask")
  const select = (mode: string) => sessionComputerSelectRequestSchema.safeParse({
    computerId: desktop.id, access: { mode, duration: "hour", version: "current" },
  }).success
  for (const mode of ["ask", "auto", "full"]) assert.equal(select(mode), true)
  assert.equal(select("reads"), false)
})

test("the picker round-trips unavailable and lock codes", () => {
  assert.deepEqual(sessionComputerStateSchema.parse(codedState), codedState)
})

test("the picker round-trips sandbox modes, the required lock, and access actions", () => {
  for (const sandboxMode of ["tools", "only", null]) {
    const pickerState = {
      ...codedState,
      computers: [{ ...codedDesktop, canAllowAccess: false }, vmNeedingAccess],
      lockedCode: sandboxMode === null ? null : "local_sandbox_required",
      lockedReason: sandboxMode === null ? null : "Your organization requires OpenWork Sandbox.",
      sandboxMode,
    }
    assert.deepEqual(sessionComputerStateSchema.parse(pickerState), pickerState)
    const response = { ...pickerState, selected: false, message: "Selection is locked." }
    assert.deepEqual(sessionComputerSelectResponseSchema.parse(response), response)
  }
})

test("the picker treats unknown codes and sandbox modes as null and preserves the rest of the state", () => {
  assert.deepEqual(sessionComputerStateSchema.parse({
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: "future_refusal" }],
    lockedCode: "future_lock",
    sandboxMode: "future_mode",
  }), {
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: null }],
    lockedCode: null,
    sandboxMode: null,
  })
})

test("the picker round-trips explicit null codes", () => {
  const uncodedState = { ...state, computers: [{ ...desktop, unavailableCode: null }], lockedCode: null }
  assert.deepEqual(sessionComputerStateSchema.parse(uncodedState), uncodedState)
})

test("the picker treats wrong-type codes as null and preserves the rest of the state", () => {
  assert.deepEqual(sessionComputerStateSchema.parse({
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: 42, canAllowAccess: "true" }],
    lockedCode: ["local_sandbox"],
    sandboxMode: 42,
  }), {
    ...codedState,
    computers: [{ ...codedDesktop, unavailableCode: null, canAllowAccess: false }],
    lockedCode: null,
    sandboxMode: null,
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
