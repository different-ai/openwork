/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PendingPermission } from "../src/app/types";
import { PermissionApprovalPanel, permissionCanRemember } from "../src/react-app/domains/session/chat/permission-approval-modal";

function permission(always: unknown, kind = "drive_upload_file"): PendingPermission {
  return { id: "per_one", sessionID: "ses_one", permission: kind,
    patterns: ["drive-upload:opaque-exact-scope"], always,
    metadata: { path: "/local/report.pdf", target: "Google Drive folder selected-folder", connectionId: "google-workspace" }, receivedAt: 1, protocol: "v2" };
}

describe("truthful upload approval choices", () => {
  test("one-request-only approvals do not offer a non-working session button", () => {
    for (const always of [[], undefined, null, false, [""], [17]]) {
      expect(permissionCanRemember(permission(always))).toBe(false);
      const html = renderToStaticMarkup(<PermissionApprovalPanel permission={permission(always)} respondPermission={() => {}} />);
      expect(html).toContain("Allow once");
      expect(html).not.toContain("Allow for session");
    }
  });
  test("a saveable exact scope offers session approval and shows the actual file, not its opaque rule", () => {
    const request = permission(["drive-upload:opaque-exact-scope"]);
    expect(permissionCanRemember(request)).toBe(true);
    const html = renderToStaticMarkup(<PermissionApprovalPanel permission={request} respondPermission={() => {}} />);
    expect(html).toContain("Allow for session");
    expect(html).toContain("/local/report.pdf");
    expect(html).not.toContain("drive-upload:opaque-exact-scope");
  });
  test("an unresolved default account explains why this approval is single-request-only", () => {
    const request = { ...permission([]), metadata: { path: "/local/report.pdf", target: "Google Drive" } };
    const html = renderToStaticMarkup(<PermissionApprovalPanel permission={request} respondPermission={() => {}} />);
    expect(html).toContain("Default account: approval applies to this upload only.");
    expect(html).not.toContain("Allow for session");
  });
  test("ordinary permission scopes retain their readable resource and session choice", () => {
    const request = { ...permission(["/workspace/**"], "read"), patterns: ["/workspace/**"] };
    const html = renderToStaticMarkup(<PermissionApprovalPanel permission={request} respondPermission={() => {}} />);
    expect(html).toContain("/workspace/**");
    expect(html).toContain("Allow for session");
  });
});

describe("computer-routed approvals", () => {
  test("only native prompts from this chat offer scoped access, always starting with one command", () => {
    const nativePrompt = { id: crypto.randomUUID(), scope: "a".repeat(64), version: "current", computerId: "native:build", task: true };
    const metadata = { computer: "Build box", nativeShell: true, openworkConfirmRemoteCommand: true, command: "pwd", nativePrompt };
    const request = { ...permission([], "shell"), metadata, patterns: ["pwd"] };
    const props = { permission: request, respondPermission() {}, async approveNative() {} };
    const html = renderToStaticMarkup(<PermissionApprovalPanel {...props} />);
    expect(html).toContain("Just this command");
    expect(html).toContain("Allow once");
    expect(html).not.toContain("Allow full access");
    for (const other of [
      <PermissionApprovalPanel {...props} permissionScope="once" />,
      <PermissionApprovalPanel {...props} sourceTitle="Another chat" />,
      <PermissionApprovalPanel {...props} permission={{ ...request, metadata: { ...metadata, nativeShell: false } }} />,
      <PermissionApprovalPanel {...props} permission={{ ...request, patterns: ["different"] }} />,
    ]) expect(renderToStaticMarkup(other)).not.toContain("Just this command");
  });

  test("a one-off native command names its target and makes the unchanged default clear", () => {
    const request = { ...permission([], "shell"), metadata: { computer: "Workshop", nativeShell: true, oneOff: true }, patterns: ["pwd"] };
    const html = renderToStaticMarkup(<PermissionApprovalPanel permission={request} respondPermission={() => {}} />);
    expect(html).toContain("Run a shell command on Workshop?");
    expect(html).toContain("outside the sandbox");
    expect(html).toContain("This chat stays on its current computer.");
    expect(html).not.toContain("Allow for session");
  });
  test.each([
    ["switch_computer", "Switch this chat to Workshop?", "outside the sandbox"],
    ["rename_computer", "Rename Workshop in OpenWork?", "system name stays the same"],
  ])("%s names the change and cannot be saved", (kind, title, detail) => {
    const request = { ...permission([], kind), metadata: { computer: "Workshop" }, patterns: ["Workshop (…123456)"] };
    const html = renderToStaticMarkup(<PermissionApprovalPanel permission={request} respondPermission={() => {}} />);
    expect(html).toContain(title);
    expect(html).toContain(detail);
    expect(html).toContain("Allow once");
    expect(html).not.toContain("Allow for session");
  });
  test.each([
    ["shell", "uname -s", "Approve shell?", "Run a shell command on Studio Mac?"],
    ["read", "/shared/brief.md", "Read files?", "Read files on Studio Mac?"],
    ["edit", "/shared/draft.md", "Modify files?", "Modify files on Studio Mac?"],
  ])("only the %s title changes when a computer is named", (action, scope, localTitle, remoteTitle) => {
    const request: PendingPermission = { id: "per_one", sessionID: "ses_one", permission: action,
      patterns: [scope], always: ["*"], metadata: { action }, receivedAt: 1, protocol: "v2" };
    const render = (metadata: PendingPermission["metadata"]) => renderToStaticMarkup(
      <PermissionApprovalPanel permission={{ ...request, metadata }} respondPermission={() => {}} safeStringify={() => "details"} />,
    );
    const local = render(request.metadata);
    expect(local).toContain(`>${localTitle}</div>`);
    expect(local).toContain(`title="${scope}"`);
    expect(local).toContain("Allow for session");
    for (const computer of ["", "  ", 42]) expect(render({ action, computer })).toBe(local);
    expect(render({ action, computer: "Studio Mac" })).toBe(local.replace(`>${localTitle}</div>`, `>${remoteTitle}</div>`));
  });
});

describe("one approval card for every file sent to a connected account", () => {
  const kinds = ["drive_upload_file", "drive_push_file", "gmail_create_draft_with_attachments", "outlook_create_draft_with_attachments"];
  const send = (kind: string, remember: string[]): PendingPermission => ({ id: "per_one", sessionID: "ses_one", permission: kind,
    patterns: ["report.pdf", "file-send-request:opaque"], always: remember.length ? ["file-send:opaque"] : [],
    metadata: { paths: ["report.pdf"], target: "Gmail draft to sam@example.com", connectionId: "google-workspace", fileSend: { kind, remember } }, receivedAt: 1, protocol: "v2" });

  test("each tool offers the same three choices the host said it will honor", () => {
    for (const kind of kinds) {
      const html = renderToStaticMarkup(<PermissionApprovalPanel permission={send(kind, ["session", "always"])} respondPermission={() => {}} />);
      for (const label of ["Deny", "Allow once", "Allow for this chat", "Always allow"]) expect(html).toContain(label);
      expect(html).toContain("report.pdf → Gmail draft to sam@example.com → google-workspace");
      expect(html).not.toContain("file-send-request:opaque");
      expect(html).not.toContain("Allow for session");
    }
  });
  test("choices the host will not remember are not offered", () => {
    const chat = renderToStaticMarkup(<PermissionApprovalPanel permission={send("drive_upload_file", ["session"])} respondPermission={() => {}} />);
    expect(chat).toContain("Allow for this chat");
    expect(chat).not.toContain("Always allow</button>");
    const once = renderToStaticMarkup(<PermissionApprovalPanel permission={send("drive_upload_file", [])} respondPermission={() => {}} />);
    expect(once).toContain("Allow once");
    expect(once).not.toContain("Allow for this chat");
    expect(once).toContain("This approval covers this send only.");
  });

  test.each([true, false])("Slack shows the destination and filenames with single-use approval (fileSend metadata: %s)", (withFileSend) => {
    const kind = "slack_upload_files";
    const basenames = ["chart-1.png", "chart-2.png", "chart-3.png", "chart-4.png"];
    const directory = "/workspace/private/reports";
    const paths = basenames.map(name => `${directory}/${name}`);
    const target = "Slack thread 1700000000.000100 in C0TESTCHAN1";
    const request: PendingPermission = {
      ...send(kind, []),
      patterns: paths,
      metadata: { paths, target, ...(withFileSend ? { fileSend: { kind, remember: [] } } : {}) },
    };
    const html = renderToStaticMarkup(<PermissionApprovalPanel permission={request} respondPermission={() => {}} />);
    const visible = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, "");
    expect(visible).toContain("Upload files to Slack?");
    expect(visible).toContain("People in that conversation will see these files right away.");
    expect(visible).toContain("whitespace-pre-line");
    expect(visible).toContain(`>${[target, ...basenames].join("\n")}</div>`);
    expect(visible).not.toContain(directory);
    expect(visible).toContain("Allow once");
    for (const label of ["Allow for this chat", "Always allow", "Allow for session"]) expect(visible).not.toContain(label);
  });

  test("a Cloud Computer pause says why it stopped, shows the whole command and never offers a lasting approval", () => {
    const call = { tool: "shell", input: { cwd: "/shared", command: "rm -rf dist" } };
    const request = (caution?: string): PendingPermission => ({ id: "per_cloud", sessionID: "ses_cloud", permission: "shell", patterns: [call.input.command], always: [],
      metadata: { openworkChatComputer: true, computerId: "cmp_studio", computer: "Studio", path: "/shared", command: call.input.command,
        description: `Computer action: ${JSON.stringify({ computer: "Studio", call })}`, ...(caution ? { caution } : {}) }, receivedAt: 1, protocol: "v2" });
    const paused = renderToStaticMarkup(<PermissionApprovalPanel permission={request("delete files in bulk")} permissionScope="once" respondPermission={() => {}} />);
    expect(paused).toContain("Run a shell command in shared on Studio?");
    expect(paused).toContain("OpenWork paused because this can delete files in bulk. Your answer applies only to this request.");
    expect(paused).toContain("rm -rf dist");
    expect(paused).toContain("Allow once");
    for (const label of ["Allow for this chat", "Always allow", "Allow for session"]) expect(paused).not.toContain(label);
    const asked = renderToStaticMarkup(<PermissionApprovalPanel permission={request()} permissionScope="once" respondPermission={() => {}} />);
    expect(asked).toContain("Cloud approvals apply only to this request.");
    expect(asked).not.toContain("OpenWork paused");
  });
});

const connectorName = "mcp:emc_fixture:create_issue";
const writePrefix = "Run a connector action that may change your connected account";
const connectorRequest = (description: string, patterns = [connectorName]) => ({
  ...permission(["*"], "openwork.cloud.connector"), patterns, metadata: { description },
});
const connectorCard = (request: PendingPermission) => renderToStaticMarkup(
  <PermissionApprovalPanel permission={request} permissionScope="once" respondPermission={() => {}} />,
);

test.each([
  ["create_app", "Create an artifact"],
  ["update_app", "Update an artifact"],
])("%s uses the engine description and only the one-time decisions", (name, title) => {
  const request = { ...permission(["*"], "openwork.cloud.agent_tool"), patterns: [name],
    metadata: { description: `${title}: "Team tracker"` } };
  const html = connectorCard(request);
  expect(html).toContain(`${title}?`);
  expect(html).toContain(`${title}: &quot;Team tracker&quot;`);
  expect(html).toContain("Allow once");
  expect(html).toContain("Deny");
  expect(html).not.toMatch(/create_app|update_app|openwork\.cloud\.agent_tool|Allow for session|Always allow/);
  const incomplete = connectorCard({ ...request, metadata: {} });
  expect(incomplete).not.toContain("Allow once");
  expect(incomplete).toContain("Deny");
});

test("native Cloud connector cards distinguish writes from reads and search, without lasting approval", () => {
  const args = String.raw`{"title":"First\u202eSecond"}`;
  const write = connectorCard(connectorRequest(`${writePrefix}: ${connectorName}\nArguments: ${args}`));
  const readName = "mcp:emc_fixture:read_issue";
  const read = connectorCard(connectorRequest(`Read from a connected account: ${readName}\nArguments: {"id":1}`, [readName]));
  const search = connectorCard(connectorRequest('Search connected accounts: "open issues"', ["open issues"]));
  expect(write).toContain("Run “create issue” in a connected account?");
  expect(write).toContain("It may change data and can’t be undone here.");
  expect(write).toContain("lucide-shield-alert");
  expect(read).toContain("The agent receives the result.");
  expect(read).toContain("lucide-shield-check");
  expect(search).toContain("Search available connector actions for “open issues”?");
  for (const html of [write, read, search]) {
    expect(html).toContain("Allow once");
    expect(html).toContain("Request details");
    for (const label of ["Allow for session", "Allow for this chat", "Always allow"]) expect(html).not.toContain(label);
  }
});

test("native Cloud connector cards refuse an incomplete or mismatched action", () => {
  const requests = [
    connectorRequest(`${writePrefix}: ${connectorName}\nArguments: {"title"`),
    connectorRequest(`${writePrefix}: ${connectorName}\nArguments: {"title":"${"x".repeat(2_000)}"}`),
    connectorRequest(`${writePrefix}: ${connectorName}\nArguments: {}`, ["mcp:emc_other:create_issue"]),
    connectorRequest('Search connected accounts: "open issues"', ["closed issues"]),
  ];
  for (const request of requests) {
    const html = connectorCard(request);
    expect(html).toContain("The full action isn’t available.");
    expect(html).toContain("Deny");
    expect(html).not.toContain("Allow once");
  }
});
