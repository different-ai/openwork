import { expect, test } from "bun:test"
import type { DynamicToolUIPart } from "ai"
import { skillDisplayName } from "../src/lib/build-in-tools"
import { getCapabilityCallSentence } from "../src/lib/capability-call"
import { getToolActivityLabel } from "../src/lib/tool-activity"

function call(toolName: string, input: unknown): DynamicToolUIPart {
  return { type: "dynamic-tool", toolCallId: "c1", toolName, input, state: "output-available", output: "{}" }
}

test("Code Mode engine tools never name the engine or its plumbing", () => {
  const index = getCapabilityCallSentence(call("opencode_read_mcp_resource", { server: "openwork-cloud", uri: "skill://index.json" }))
  expect(index).toMatchObject({ service: null, past: "Looked through your skills" })

  const skill = getCapabilityCallSentence(call("opencode_read_mcp_resource", { server: "openwork-cloud", uri: "skill://debug-openwork-logs-ex2w5r7s/SKILL.md" }))
  expect(skill).toMatchObject({ service: null, past: "Used your debug-openwork-logs skill" })

  const document = getCapabilityCallSentence(call("opencode_read_mcp_resource", { server: "openwork-cloud", uri: "openwork://agent/guidance.md" }))
  expect(document).toMatchObject({ service: "OpenWork Cloud", past: "Read a document from OpenWork Cloud" })

  expect(getCapabilityCallSentence(call("opencode_session_move", { directory: "/Users/me/work/repo-fix/" })).past).toBe("Moved this chat to repo-fix")
  expect(getCapabilityCallSentence(call("opencode_models", { query: "opus" })).past).toBe("Looked up models")

  for (const name of ["opencode_read_mcp_resource", "opencode_list_mcp_resources", "opencode_session_rename", "opencode_something_new"]) {
    const sentence = getCapabilityCallSentence(call(name, {}))
    expect(`${sentence.past} ${sentence.service ?? ""}`).not.toMatch(/opencode|mcp/i)
  }
})

test("Drive upload activity names the upload and file, never the noun Drive as a verb", () => {
  for (const path of ["/private/reports/archive.zip", String.raw`C:\Reports\archive.zip`]) {
    const sentence = getCapabilityCallSentence(call("openwork_drive_upload", { path }));
    expect(sentence).toEqual({ service: "Google Drive", present: "Uploading “archive.zip” to Google Drive", past: "Uploaded “archive.zip” to Google Drive", failure: "Couldn't upload “archive.zip” to Google Drive" });
    expect(JSON.stringify(sentence)).not.toContain("Couldn't drive");
    expect(JSON.stringify(sentence)).not.toContain("Reports");
  }
  expect(getCapabilityCallSentence(call("openwork_drive_upload", {})).failure).toBe("Couldn't upload a file to Google Drive");
});

test("Slack upload activity uses a basename for a single file", () => {
  for (const path of ["chart-1.png", "/private/reports/chart-1.png", String.raw`C:\Reports\chart-1.png`]) {
    expect(getCapabilityCallSentence(call("openwork_slack_upload", {
      channelId: "C00000000",
      threadTs: "1234567890.123456",
      initialComment: "Charts for review",
      connectionId: "emc_test",
      paths: [path],
    }))).toEqual({
      service: "Slack",
      present: "Uploading chart-1.png to Slack",
      past: "Uploaded chart-1.png to Slack",
      failure: "Couldn't upload chart-1.png to Slack",
    })
  }
})

test("Slack upload activity uses a file count for multiple files", () => {
  const paths = ["chart-1.png", "chart-2.png", "chart-3.png", "chart-4.png"]
  expect(getCapabilityCallSentence(call("openwork_slack_upload", { channelId: "C00000000", paths }))).toEqual({
    service: "Slack",
    present: "Uploading 4 files to Slack",
    past: "Uploaded 4 files to Slack",
    failure: "Couldn't upload 4 files to Slack",
  })
})

test("Slack upload activity falls back to generic wording for missing or invalid input", () => {
  for (const input of [undefined, null, "{", {}, { paths: "chart-1.png" }, { paths: [] }, { paths: [null] }, { paths: [" "] }]) {
    expect(getCapabilityCallSentence(call("openwork_slack_upload", input))).toEqual({
      service: "Slack",
      present: "Uploading files to Slack",
      past: "Uploaded files to Slack",
      failure: "Couldn't upload files to Slack",
    })
  }
})

test("private value activity does not invent a service or expose inputs", () => {
  expect(getCapabilityCallSentence(call("use_private_values", { values: [{ name: "EXAMPLE_KEY" }] }))).toEqual({
    service: null, past: "Used private values", present: "Using private values", failure: "Couldn't use private values",
  })
})

test("the native skill tool names the skill a person would recognize", () => {
  expect(skillDisplayName({ id: "openwork-cloud-debug-openwork-logs-ex2w5r7s" })).toBe("debug-openwork-logs")
  expect(skillDisplayName({ id: "openwork-cloud-create-skill" })).toBe("create-skill")
  expect(skillDisplayName({ id: "openwork-cloud-get-environment-variable-zepjtfnn" })).toBe("get-environment-variable")
  expect(skillDisplayName({ id: "openwork-cloud-release-zepjtfnn-ex2w5r7s" })).toBe("release")
  expect(skillDisplayName({ id: "release" })).toBe("release")
  expect(skillDisplayName({ name: "release" })).toBe("release")
  expect(skillDisplayName(undefined)).toBe("")
})

test("a connection action listed as its own Connect tool reads like the same action run through execute_capability", () => {
  const past = (toolName: string, connectionName: string | undefined, input: Record<string, unknown> = {}) =>
    getCapabilityCallSentence(call(toolName, input), { includeQuery: true, connectionName }).past

  expect(past("openwork-cloud_linear_list_issues", "Linear")).toBe("Listed issues · Linear")
  expect(past("openwork-cloud_linear_2_list_issues", "Linear")).toBe("Listed issues · Linear")
  expect(past("openwork-cloud_slack_slack_send_message", "Slack")).toBe("Sent message · Slack")
  expect(past("openwork-cloud_plain_getThreadDetails", "Plain")).toBe("Fetched thread details · Plain")
  expect(past("openwork-cloud_notion_notion-search", "Notion", { query: "roadmap" })).toBe("Searched Notion for “roadmap”")
  expect(past("openwork-cloud_google_workspace_getCapabilitiesGoogleWorkspaceCalendarEvents", "Google Workspace"))
    .toBe("Fetched calendar events · Google Workspace")
  expect(past("openwork-cloud_google_workspace_postCapabilitiesGoogleWorkspaceGmailDrafts", "Google Workspace"))
    .toBe("Created gmail drafts · Google Workspace")

  // Without a connector the label still never shows the engine's tool prefix.
  for (const name of [undefined, "OpenWork Cloud"]) {
    expect(past("openwork-cloud_linear_list_issues", name)).not.toMatch(/openwork-cloud/i)
  }
})

test("OpenWork management capabilities format readable verbs instead of falling back to 'a capability'", () => {
  expect(getCapabilityCallSentence(call("execute_capability", { name: "archiveAutomation" }))).toEqual({
    service: null,
    present: "Archiving automation",
    past: "Archived automation",
    failure: "Couldn't archive automation",
  })
  expect(getCapabilityCallSentence(call("execute_capability", { name: "deactivateAutomation" }))).toEqual({
    service: null,
    present: "Deactivating automation",
    past: "Deactivated automation",
    failure: "Couldn't deactivate automation",
  })
  expect(getCapabilityCallSentence(call("execute_capability", { name: "rememberForPersonalAgent" }))).toEqual({
    service: null,
    present: "Remembering for personal agent",
    past: "Remembered for personal agent",
    failure: "Couldn't remember for personal agent",
  })
})

test.each([
  ["prepare_app", "Preparing", "Prepared", "Couldn't prepare"],
  ["create_app", "Creating", "Created", "Couldn't create"],
  ["update_app", "Updating", "Updated", "Couldn't update"],
  ["read_app", "Reading", "Read", "Couldn't read"],
])("%s shares artifact activity with Desktop in every state", (name, present, past, failure) => {
  for (const title of [undefined, "  Team tracker  "]) {
    const target = title ? "“Team tracker”" : "an artifact"
    const done = call(name, { title, appId: "private-artifact-id" })
    expect(getToolActivityLabel({ ...done, state: "input-available" })).toBe(`${present} ${target}`)
    expect(getToolActivityLabel(done)).toBe(`${past} ${target}`)
    expect(getToolActivityLabel({ ...done, state: "output-error", errorText: "Not available" })).toBe(`${failure} ${target}`)
    expect(getCapabilityCallSentence(done)).toEqual(getCapabilityCallSentence({ ...done, toolName: `openwork-cloud_${name}` }))
  }
})

test.each([
  ["search_capabilities", "Searching your connections for “team tracker”", "Searched your connections for “team tracker”", "Couldn't search your connections"],
  ["execute_capability", "Running an action for “team tracker”", "Ran an action for “team tracker”", "Couldn't run the action"],
])("%s shares Desktop activity without showing an action identifier", (name, present, past, failure) => {
  for (const title of [undefined, "Team tracker"]) {
    const done = call(name, { title, query: "team tracker", name: "internal_fixture_identifier" })
    expect(getToolActivityLabel({ ...done, state: "input-available" })).toBe(present)
    expect(getToolActivityLabel(done)).toBe(past)
    expect(getToolActivityLabel({ ...done, state: "output-error", errorText: "Not available" })).toBe(failure)
    expect(getCapabilityCallSentence(done)).toEqual(getCapabilityCallSentence({ ...done, toolName: `openwork-cloud_${name}` }))
  }
})

test("Cloud connector action rows report completed, denied, blocked and unconfirmed writes", () => {
  const part = call("cloud_connector_act", { name: "mcp:emc_fixture:create_issue" })
  expect(getCapabilityCallSentence(part).past).toBe("Created issue")
  for (const [errorText, failure] of [
    ["The user rejected this tool call. Do not retry it or use another computer.", "Connector action denied — no changes made"],
    ["Your organization blocked this connector action.", "Connector action blocked by your organization"],
    ["Could not confirm whether the connected account changed.", "Connector outcome unknown — check the account before trying again"],
  ]) expect(getCapabilityCallSentence({ ...part, state: "output-error", errorText }).failure).toBe(failure)
})
