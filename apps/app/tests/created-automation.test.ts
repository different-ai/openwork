import { expect, test } from "bun:test"
import type { DynamicToolUIPart } from "ai"
import type { AutomationDetail } from "@openwork/types/automations"

import { createdAutomationFromToolPart } from "../src/react-app/domains/automations/created-automation"
import { codeModeToolCalls } from "../src/lib/code-mode-tools"

const detail = {
  automation: {
    id: "automation-example",
    organizationId: "organization-example",
    ownerMemberId: "member-example",
    name: "Morning summary",
    state: "active",
    currentRevisionId: "revision-example",
    nextDueAt: 1_800_000_000_000,
    latestRunAt: null,
    needsAttentionReason: null,
    agentId: null,
    createdAt: 1_799_900_000_000,
    updatedAt: 1_799_900_000_000,
    archivedAt: null,
  },
  revision: {
    id: "revision-example",
    automationId: "automation-example",
    version: 1,
    instructions: "Prepare a morning summary.",
    schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
    model: { providerId: "example", modelId: "example-model" },
    executionTarget: "cloud",
    maximumRuntimeMs: 120_000,
    digest: "example-revision-digest",
    createdAt: 1_799_900_000_000,
  },
  latestRun: null,
} satisfies AutomationDetail
const { automation, revision } = detail
const created = { automation, revision }
const operation = "createCloudAutomation"
const content = [{ type: "text", text: JSON.stringify(detail) }]

type AvailablePart = Extract<DynamicToolUIPart, { state: "output-available" }>

function tool(output: unknown = detail, name = operation): AvailablePart {
  return {
    type: "dynamic-tool",
    toolName: "openwork-cloud_execute_capability",
    toolCallId: "call-example",
    state: "output-available",
    input: { name },
    output,
  }
}

test("reads active cloud creations from the tool's wire formats", () => {
  for (const output of [
    detail,
    JSON.stringify(detail),
    content,
    JSON.stringify(content),
    { isError: false, content },
    { structuredContent: detail, content: [{ type: "text", text: "Created." }] },
  ]) {
    expect(createdAutomationFromToolPart(tool(output))).toEqual(created)
  }
  expect(createdAutomationFromToolPart({
    ...tool("Created."),
    callProviderMetadata: { openwork: { mcpResult: { structuredContent: { ...detail } } } },
  })).toEqual(created)
})

test("recognizes the exact operation with Den namespacing", () => {
  for (const name of [`den:${operation}`, `den.${operation}`, `tools.den.${operation}`]) {
    expect(createdAutomationFromToolPart(tool(detail, name))).toEqual(created)
  }
  expect(createdAutomationFromToolPart({
    ...tool(), toolName: `openwork-cloud_den_${operation}`, input: {},
  })).toEqual(created)
  for (const name of [
    "createAutomation", "updateAutomation", "runAutomationNow", "listAutomations",
    "createPersonalAgentRoutine", "createCloudAutomationSomething", "notcreateCloudAutomation",
    "mcp:other:createCloudAutomation", "den:createCloudAutomationSomething",
  ]) {
    expect(createdAutomationFromToolPart(tool(detail, name))).toBeNull()
  }
  expect(createdAutomationFromToolPart({ ...tool(), toolName: "other_execute_capability" })).toBeNull()
})

test("does not treat an incomplete or failed tool step as a creation", () => {
  const { output, ...base } = tool()
  expect(createdAutomationFromToolPart({ ...base, state: "input-available" })).toBeNull()
  expect(createdAutomationFromToolPart({ ...base, state: "output-error", errorText: JSON.stringify(output) })).toBeNull()
})

test("rejects malformed details, errors, approvals, runs, and lists", () => {
  for (const output of [
    null, "{invalid", [], { automation, revision }, { ...detail, revision: { ...revision, digest: "short" } },
    { ...detail, revision: { ...revision, id: "different-revision" } },
    { isError: true, content, structuredContent: detail },
    { content: [{ type: "text", text: JSON.stringify({ error: "tool_requires_approval" }) }], structuredContent: detail },
    { status: "pending", structuredContent: detail },
    { state: "pending", requestId: "request-example" },
    { items: [detail], nextCursor: null },
    { run: { id: "run-example" }, automation, revision, events: [] },
  ]) {
    expect(createdAutomationFromToolPart(tool(output))).toBeNull()
  }
  expect(createdAutomationFromToolPart({
    ...tool(), callProviderMetadata: { openwork: { mcpResult: { isError: true } } },
  })).toBeNull()
})

test("only reports active creations outside personal agent routines", () => {
  for (const state of ["inactive", "needs_attention", "archived"]) {
    expect(createdAutomationFromToolPart(tool({ ...detail, automation: { ...automation, state } }))).toBeNull()
  }
  expect(createdAutomationFromToolPart(tool({
    ...detail, automation: { ...automation, agentId: "agent-example" },
  }))).toBeNull()
  expect(createdAutomationFromToolPart(tool({
    ...detail, revision: { ...revision, executionTarget: "desktop" },
  }))).toBeNull()
})

test("recognizes a completed Code Mode call only once it is expanded", () => {
  const toolName = "openwork-cloud.execute_capability"
  const input = { name: operation }
  const outer: DynamicToolUIPart = {
    ...tool(),
    toolName: "execute",
    callProviderMetadata: { openwork: { codeMode: {
      calls: [{ tool: toolName, input, status: "completed" }],
      details: [{ tool: toolName, input, ordinal: 0, output: { isError: false, content } }],
    } } },
  }
  expect(createdAutomationFromToolPart(outer)).toBeNull()
  expect(codeModeToolCalls(outer)?.map(createdAutomationFromToolPart)).toEqual([created])
})
