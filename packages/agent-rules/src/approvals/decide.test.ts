import assert from "node:assert/strict"
import { test } from "node:test"
import { decideToolCall, type DecideToolCallInput, type ToolDecision, type ToolEffect } from "./decide.ts"

const actions = [
  ["read a file", "read", "run", "ask", "run"],
  ["write a file outside the plan folder", "write", "refuse", "ask", "run"],
  ["run an ordinary shell command", "write", "refuse", "ask", "run"],
  ["read a connected account", "read", "run", "ask", "run"],
  ["change a connected account", "external", "refuse", "ask", "ask"],
  ["create a private artifact", "external", "refuse", "ask", "ask"],
  ["read a skill", "read", "run", "ask", "run"],
  ["run a script that calls tools", "script", "refuse", "ask", "run"],
  ["delegate to a read-bounded sub-agent", "delegation", "run", "ask", "run"],
  ["send a file out", "external", "refuse", "ask", "ask"],
  ["answer a question or submit a form", "question", "run", "run", "run"],
  ["launch an existing artifact without bound actions", "read", "run", "ask", "run"],
] as const satisfies readonly (readonly [string, ToolEffect, ToolDecision, ToolDecision, ToolDecision])[]

const defaults = { agentMode: "build", approvalMode: "auto", origin: "model", originAllowed: true, remembered: false } as const

function decide(effect: ToolEffect, overrides: Partial<DecideToolCallInput> = {}) {
  return decideToolCall({ ...defaults, effect, ...overrides })
}

for (const [action, effect, plan, ask, auto] of actions) {
  test(action, () => {
    assert.equal(decide(effect, { agentMode: "plan" }), plan)
    assert.equal(decide(effect, { approvalMode: "ask" }), ask)
    assert.equal(decide(effect), auto)
    assert.equal(decide(effect, { agentMode: "plan", approvalMode: "ask" }), plan === "refuse" ? plan : ask)
  })
}

test("Plan refuses changes and arbitrary scripts before considering any approval", () => {
  for (const effect of ["write", "external", "script"] as const)
    for (const approvalMode of ["auto", "ask"] as const)
      for (const origin of ["model", "code", "child"] as const)
        assert.equal(decide(effect, { agentMode: "plan", approvalMode, origin, remembered: true, requireApproval: true }), "refuse")
})

test("external changes always require fresh approval in Build", () => {
  for (const approvalMode of ["auto", "ask"] as const)
    for (const origin of ["model", "code", "child"] as const)
      for (const remembered of [false, true])
        assert.equal(decide("external", { approvalMode, origin, remembered }), "ask")
})

test("scripts and children cannot gain privileges by changing origin", () => {
  for (const effect of new Set<ToolEffect>([...actions.map(([, value]) => value), "discovery"]))
    for (const agentMode of ["build", "plan"] as const)
      for (const approvalMode of ["auto", "ask"] as const)
        for (const origin of ["code", "child"] as const) {
          const scope = { agentMode, approvalMode }
          assert.equal(decide(effect, { ...scope, origin }), decide(effect, scope))
          assert.equal(decide(effect, { ...scope, origin, originAllowed: false }), "refuse")
        }
})

test("discovery needs no card; forced approval cannot be waived by a remembered choice", () => {
  assert.equal(decide("discovery", { agentMode: "plan", approvalMode: "ask" }), "run")
  assert.equal(decide("read", { agentMode: "plan", approvalMode: "ask", remembered: true }), "run")
  assert.equal(decide("write", { approvalMode: "ask", remembered: true }), "run")
  assert.equal(decide("write", { requireApproval: true, remembered: true }), "ask")
  assert.equal(decide("script", { approvalMode: "ask", remembered: true }), "ask")
  assert.equal(decide("delegation", { approvalMode: "ask", remembered: true }), "ask")
})
