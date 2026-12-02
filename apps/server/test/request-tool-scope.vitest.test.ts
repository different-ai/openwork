import { expect, test } from "vitest";
import { cloudConnected, groupsUsedIn, scopeRequestTools, sessionGroups } from "../src/opencode-plugins/request-tool-scope.js";

const offered = () => Object.fromEntries([
  "shell", "read", "computer_discover", "computer_open", "computer_script", "computer_act", "computer_observe", "computer_run",
  "browser_tabs", "browser_open", "browser_act", "browser_observe", "webmcp_call_tool", "openwork_drive_upload", "drive_pull_file",
].map(name => [name, { description: name, input: {} }]));
const cloudTools = new Set(["openwork_drive_upload", "drive_pull_file"]);
const called = (name: string) => [{ role: "user", content: [{ type: "text", text: "hi" }] }, { role: "assistant", content: [{ type: "tool-call", id: "c", name, input: {} }] }];

test("a new chat is offered only the tools that open an app or the browser", () => {
  const tools = offered();
  scopeRequestTools(tools, groupsUsedIn([{ role: "user", content: [{ type: "text", text: "hi" }] }]), cloudTools);
  expect(Object.keys(tools)).toEqual(["shell", "read", "computer_discover", "computer_open", "computer_script", "browser_tabs", "browser_open"]);
});

test("opening an app adds the computer tools and leaves the browser ones out until the browser is used", () => {
  const tools = offered();
  scopeRequestTools(tools, groupsUsedIn(called("computer_open")), null);
  expect(Object.keys(tools)).toEqual(expect.arrayContaining(["computer_act", "computer_observe", "computer_run", "openwork_drive_upload"]));
  expect(Object.keys(tools)).not.toContain("browser_act");
  const browsing = offered();
  scopeRequestTools(browsing, groupsUsedIn(called("browser_tabs")), null);
  expect(Object.keys(browsing)).toEqual(expect.arrayContaining(["browser_act", "browser_observe", "webmcp_call_tool"]));
  expect(Object.keys(browsing)).not.toContain("computer_act");
});

test("listing apps or running an app script does not count as opening an app", () => {
  expect([...groupsUsedIn([...called("computer_discover"), ...called("computer_script")])]).toEqual([]);
});

test("a chat keeps its opened tools after compaction drops the call from history", () => {
  const groups = sessionGroups();
  groups.mark("ses_1", "computer_open");
  groups.mark("ses_1", "computer_discover");
  expect([...groups.get("ses_1")]).toEqual(["computer"]);
  expect([...groups.get("ses_2")]).toEqual([]);
});

test("Drive and mail tools need OpenWork Connect", () => {
  expect(cloudConnected({ data: [{ name: "openwork-cloud", status: { status: "connected" } }] })).toBe(true);
  expect(cloudConnected({ data: [{ name: "openwork-cloud", status: { status: "needs_auth" } }] })).toBe(false);
  expect(cloudConnected({ data: [] })).toBe(false);
});
