import { test, expect, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupSandboxTools, type HostNativeTool, type SandboxInferenceEvent, type SandboxPluginContext, type SandboxToolMode } from "../src/opencode-plugins/openwork-sandbox-v2.js";
import type { ComputerRouting } from "../src/opencode-plugins/computer-routing-v2.js";
import { createComputerService } from "../src/computers/service.js";
import { computerChangeSchema, computerJobSchema, nativeShellToolInput } from "../src/computers/native-chat.js";
import { providerSchemaProblems } from "../src/opencode-plugins/provider-safe-tool-schema.js";
import { computerPermissionRequests, computerPermissionsSchema } from "../src/computers/permissions.js";
import { translateComputerInput } from "../src/computers/input.js";
import { shellPermissions } from "../src/computers/shell-permissions.js";
import { SANDBOX_TOOL_NAMES } from "../src/sandbox-tool-host.js";
import { computerBridgeFixture, computersFixture } from "./fixtures/computers.js";

const root = { sessionId: "root", directory: "/root-folder" };
const nativeBinding = {
  id: `native:rdv_${"1".repeat(26)}`, label: "Build laptop · Native shell", folder: "/",
  platform: "win32" as const,
  nativeGrantId: "d9428888-122b-4d3c-bfda-c46c972fa523", revision: "de305d54-75b4-431b-adb2-eb6b9e546014",
};
async function fixture(
  initial: Awaited<ReturnType<ComputerRouting["status"]>>, withPermission = true, personal = false,
  options: { binding?: typeof nativeBinding; mode?: SandboxToolMode } = {},
) {
  let feature = initial;
  let mode = options.mode ?? "off";
  let selected = true;
  const service = createComputerService(computersFixture("/root-folder"), {
    async authorize() { throw new Error("Den authorization should not be reached in this test"); },
    async status() { return "off"; }, async listComputers() { return { status: "off" }; },
    async runNative() { throw new Error("Dispatch goes through the test spy"); },
  });
  const host = vi.fn(async () => "host result");
  const guest = vi.fn(async () => ({ content: [{ type: "text" as const, text: "guest result" }] }));
  const run = vi.fn<ComputerRouting["execute"]>(async () => ({ content: [{ type: "text", text: "remote result" }] }));
  const pick = vi.fn<ComputerRouting["select"]>(async (_location, input) => {
    if (input.computer === "this computer") selected = false;
    return "selected";
  });
  const binding = vi.fn<ComputerRouting["binding"]>(async ({ sessionId }) => sessionId === "root" && selected
    ? options.binding ?? { id: "vm", label: "Build box", folder: "/workspace", ...(personal ? { shares: { surface: "sandbox", folders: ["/workspace"] } } : {}) }
    : null);
  const permissions = vi.fn<ComputerRouting["permissions"]>(async (location, name, input) => {
    const target = await binding(location);
    return target ? service.permissions(target, name, input) : null;
  });
  const assert = vi.fn<NonNullable<SandboxPluginContext["permission"]>["assert"]>(async () => {});
  const available = new Map<string, HostNativeTool>();
  const inference = new Map<string, (event: SandboxInferenceEvent) => Promise<void>>();
  const registration = { async dispose() {} };
  let before: (event: { tool: string; sessionID?: string }) => Promise<void> = async () => {};
  let refresh = async () => {};
  let render = () => {};
  const context: SandboxPluginContext = {
    options: {}, ...(withPermission ? { permission: { assert, async hook() { return registration; } } } : {}), tool: {
      async transform(transform) {
        render = () => {
          const native = [...SANDBOX_TOOL_NAMES, "patch", "read_audio", "drive_pull_file", "subagent"].map(id => ({ id, name: id, input: {}, description: id, execute: host }));
          available.clear();
          transform({ list: () => native, remove: id => available.delete(id), add: tool => { available.set(tool.name, tool); } });
        };
        render();
        return registration;
      },
      async reload() { render(); },
      async hook(_name, callback) { before = callback; return registration; },
    },
    mcp: { async transform() { return registration; }, async reload() {} },
    session: {
      async get({ sessionID }) { return { ...(sessionID === "child" ? { parentID: "root" } : {}), location: { directory: "/root-folder" } }; },
      async hook(name, callback) {
        if (name === "prompt") refresh = async () => callback({ tools: {}, system: [] });
        else inference.set(name, callback);
        return registration;
      },
    },
  };
  const close = await setupSandboxTools(context, {
    async status() { return mode; },
    execute: guest,
    computers: { async status() { return feature; }, execute: run, select: pick, binding, permissions },
  });
  const invoke = (name: string, sessionID: string, input: unknown = { command: "pwd" }, signal = new AbortController().signal) => {
    const tool = available.get(name);
    if (!tool) throw new Error(`${name} is absent`);
    return tool.execute(input, { sessionID, signal, id: "call-shell", messageID: "msg-shell", agent: "worker" });
  };
  return {
    available, invoke, host, guest, run, assert, pick, permissions, inference, close,
    async before(tool: string, sessionID: string) { await before({ tool, sessionID }); },
    setMode(value: SandboxToolMode) { mode = value; },
    async changeStatus(value: typeof initial) { feature = value; await refresh(); },
  };
}

for (const personal of [false, true]) {
test(`a child asserts its own permission before dispatch (personal: ${personal})`, async () => {
  const f = await fixture("enabled", true, personal);
  const asked = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  f.assert.mockImplementationOnce(() => { asked.resolve(); return approved.promise; });
  const result = f.invoke("shell", "child");
  await asked.promise;
  expect(f.assert).toHaveBeenCalledExactlyOnceWith({
    sessionID: "child", agent: "worker", source: { type: "tool", id: "call-shell", messageID: "msg-shell" },
    action: "shell", resources: ["pwd"], save: ["pwd *"], metadata: { computer: "Build box" },
  });
  expect(f.permissions).toHaveBeenCalledExactlyOnceWith(root, "shell", { command: "pwd" }, expect.any(AbortSignal));
  expect(f.run).not.toHaveBeenCalled();
  approved.resolve();
  expect(await result).toEqual({ content: [{ type: "text", text: "remote result" }], output: {} });
  expect(f.run).toHaveBeenCalledExactlyOnceWith(root, expect.objectContaining({ bindingId: "vm" }), "shell", { command: "pwd" }, expect.any(AbortSignal));
  expect(f.host).not.toHaveBeenCalled();
});

test(`the engine's reject and deny propagate without local fallback (personal: ${personal})`, async () => {
  const f = await fixture("enabled", true, personal);
  const declined = new Error("Fixture engine decline");
  f.assert.mockRejectedValueOnce(declined);
  await expect(f.invoke("shell", "root")).rejects.toBe(declined);
  const denied = new Error("Permission denied: shell");
  f.assert.mockRejectedValueOnce(denied);
  await expect(f.invoke("shell", "root")).rejects.toBe(denied);
  expect(f.run).not.toHaveBeenCalled();
  expect(f.host).not.toHaveBeenCalled();
});

}

test("cancelling during approval prevents dispatch even if the assertion then resolves", async () => {
  const f = await fixture("enabled");
  const controller = new AbortController();
  const stopped = new Error("Fixture stop");
  f.assert.mockImplementationOnce(async () => controller.abort(stopped));
  await expect(f.invoke("shell", "root", { command: "pwd" }, controller.signal)).rejects.toBe(stopped);
  expect(f.run).not.toHaveBeenCalled();
  expect(f.host).not.toHaveBeenCalled();
});

test("bound local-only tools refuse; unbound chats and other tools keep the original executor", async () => {
  const f = await fixture("enabled");
  await expect(f.invoke("patch", "child")).rejects.toThrow("only works on this computer");
  expect(f.host).not.toHaveBeenCalled();
  expect(await f.invoke("shell", "unbound")).toBe("host result");
  expect(await f.invoke("subagent", "root")).toBe("host result");
  expect(f.assert).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
  await f.invoke("runs_on", "child", { computer: "Build box" });
  expect(f.pick).toHaveBeenCalledWith(root, { computer: "Build box" }, expect.any(AbortSignal));
});

test("the computer tools reach the model without rules that providers reject, and OpenWork still enforces them", async () => {
  const f = await fixture("enabled");
  for (const input of [f.available.get("runs_on")?.input, nativeShellToolInput]) {
    expect(providerSchemaProblems(input)).toEqual([]);
    expect(JSON.stringify(input)).not.toContain("\\p{");
  }
  const job = (command: string) => computerJobSchema.safeParse({ computer: nativeBinding.id, command }).success;
  expect([job("a".repeat(96_000)), job("a".repeat(96_001)), job(" "), job("a\0b")]).toEqual([true, false, false, false]);
  const rename = (renameTo: string) => computerChangeSchema.safeParse({ computer: `rdv_${"1".repeat(26)}`, renameTo }).success;
  expect([rename("Café PC"), rename("Build\u0007box"), rename("Build\u202ebox"), rename("Build\u2028box")]).toEqual([true, false, false, false]);
});

test("with Computers off at startup, a saved binding blocks shell but an unbound chat runs locally", async () => {
  const f = await fixture("off");
  expect(f.available.has("runs_on")).toBe(false);
  await expect(f.invoke("shell", "root")).rejects.toThrow("Running work on other computers is turned off. Nothing ran.");
  expect(f.host).not.toHaveBeenCalled();
  expect(await f.invoke("shell", "unbound")).toBe("host result");
  expect(f.permissions).not.toHaveBeenCalled();
  expect(f.assert).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

test.each(SANDBOX_TOOL_NAMES)("disabling Computers blocks %s in a child of a remote-bound chat", async name => {
  const f = await fixture("enabled");
  await f.changeStatus("off");
  await expect(f.invoke(name, "child")).rejects.toThrow("Running work on other computers is turned off. Nothing ran.");
  expect(f.host).not.toHaveBeenCalled();
  expect(f.permissions).not.toHaveBeenCalled();
  expect(f.assert).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

test("an unavailable Den does not convert bound tools into local tools", async () => {
  const f = await fixture("enabled");
  await f.changeStatus("unavailable");
  f.run.mockRejectedValueOnce(new Error("couldn't check access to your computers"));
  await expect(f.invoke("shell", "root")).rejects.toThrow("couldn't check access to your computers");
  expect(f.host).not.toHaveBeenCalled();
});

test("an engine without permission support fails closed only for a bound tool", async () => {
  const f = await fixture("enabled", false);
  await expect(f.invoke("shell", "root")).rejects.toThrow("Nothing ran on the other computer. Update OpenWork");
  expect(f.run).not.toHaveBeenCalled();
  expect(f.host).not.toHaveBeenCalled();
  expect(await f.invoke("shell", "unbound")).toBe("host result");
});

test("a native binding scopes tools per chat, including child and late-registered file tools", async () => {
  const f = await fixture("enabled", true, false, { binding: nativeBinding });
  try {
    const blocked = [...SANDBOX_TOOL_NAMES.filter(id => id !== "shell"), "patch", "read_audio", "drive_pull_file"];
    const event = {
      sessionID: "child", tools: Object.fromEntries([...blocked, "shell", "runs_on", "subagent", "use_private_values"].map(id => [id, {}])),
      system: [],
    };
    await f.inference.get("context")?.(event);
    expect(Object.keys(event.tools)).toEqual(["shell", "runs_on", "subagent"]);
    expect(event.tools.shell).toMatchObject({ input: { properties: { timeout: { minimum: 1, maximum: 2_147_483_646 } } } });
    expect(event.tools.shell).not.toHaveProperty("input.properties.background");
    expect(event.system).toEqual([expect.objectContaining({ text: expect.stringContaining("Use the `shell` tool for commands and file operations") })]);
    expect(event.system).toEqual([expect.objectContaining({ text: expect.stringContaining("Windows cmd.exe") })]);
    for (const id of blocked) await expect(f.invoke(id, "child")).rejects.toThrow("Use the shell tool");
    await expect(f.before("use_private_values", "child")).rejects.toThrow("Use the shell tool");
    await expect(f.before("use_private_values", "unbound")).resolves.toBeUndefined();
    expect(f.host).not.toHaveBeenCalled();
    expect(f.permissions).not.toHaveBeenCalled();
    expect(await f.invoke("subagent", "child")).toBe("host result");
    await f.invoke("runs_on", "child", { computer: "this computer" });
    expect(f.pick).toHaveBeenCalledWith(root, { computer: "this computer" }, expect.any(AbortSignal));
    expect(await f.invoke("shell", "child")).toBe("host result");
  } finally { await f.close(); }
});

test.each(["tools", "only"] satisfies SandboxToolMode[])("native selection cannot fall back to host or guest in sandbox mode %s", async mode => {
  const f = await fixture("enabled", true, false, { binding: nativeBinding, mode });
  try {
    if (mode === "tools") await expect(f.invoke("shell", "child")).rejects.toThrow(/sandbox/i);
    await expect(f.invoke("sandbox_shell", "child")).rejects.toThrow(/sandbox/i);
    expect(f.host).not.toHaveBeenCalled();
    expect(f.guest).not.toHaveBeenCalled();
    expect(f.permissions).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
    if (mode === "tools") expect(await f.invoke("shell", "unbound")).toBe("host result");
    else {
      expect(f.available.has("shell")).toBe(false);
      expect(await f.invoke("sandbox_shell", "unbound")).toEqual({ content: [{ type: "text", text: "guest result" }] });
    }
  } finally { await f.close(); }
});

test("enabling the sandbox during a native approval stops dispatch", async () => {
  const f = await fixture("enabled", true, false, { binding: nativeBinding });
  try {
    f.assert.mockImplementationOnce(async () => f.setMode("tools"));
    await expect(f.invoke("shell", "child")).rejects.toThrow(/Sandbox is on or required/);
    expect(f.assert).toHaveBeenCalledOnce();
    expect(f.run).not.toHaveBeenCalled();
    expect(f.host).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

test("a captured native shell cannot dispatch after its approval hook is removed", async () => {
  const f = await fixture("enabled", true, false, { binding: nativeBinding });
  f.assert.mockImplementationOnce(() => f.close());
  await expect(f.invoke("shell", "child")).rejects.toThrow("Nothing ran on the other computer");
  expect(f.assert).toHaveBeenCalledOnce();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.host).not.toHaveBeenCalled();
});

test.each(["off", "unavailable"] as const)("a native binding fails closed with Computers %s", async status => {
  const f = await fixture(status, true, false, { binding: nativeBinding });
  try {
    await expect(f.invoke("shell", "child")).rejects.toThrow(/Native shell access/);
    await expect(f.invoke("read", "child")).rejects.toThrow("Use the shell tool");
    expect(f.host).not.toHaveBeenCalled();
    expect(f.permissions).not.toHaveBeenCalled();
    expect(await f.invoke("shell", "unbound")).toBe("host result");
  } finally { await f.close(); }
});

for (const personal of [false, true]) test.each(["Second box", "this computer", "Build box"])(`the bridge rejects stale approval after selecting %s (personal: ${personal})`, async selection => {
  const directory = await mkdtemp(join(tmpdir(), "computer-binding-test-"));
  const f = await computerBridgeFixture(computersFixture(directory), personal);
  const request = (operation: string, bindingId?: string) => fetch(f.bridge.url, {
    method: "POST", headers: { Authorization: `Bearer ${f.bridge.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ operation, directory, sessionId: "fixture-session", name: "shell", input: { command: "pwd" }, bindingId }),
  });
  try {
    const local = await request("computer-permissions");
    expect(await local.json()).toEqual({ approval: null });
    await f.service.select(directory, "fixture-session", "Build box");
    const initial = await request("computer-permissions");
    const { approval } = await initial.json();
    const { bindingId } = computerPermissionsSchema.parse(approval);
    await f.service.select(directory, "fixture-session", selection);
    const stale = await request("computer-execute", bindingId);
    expect(stale.ok).toBe(false);
    expect(await stale.json()).toEqual({ error: "This chat's computer changed while waiting for approval. Nothing ran." });
    expect(f.dispatched).toEqual([]);
  } finally { await f.close(); await rm(directory, { recursive: true, force: true }); }
});

const nativePermissions = {
  shell: { input: { command: "git status --short" }, action: "shell", resources: ["git status --short"], save: ["git status *"] },
  read: { input: { path: "../notes.txt" }, action: "read", resources: ["/notes.txt"], save: ["*"] },
  write: { input: { path: "a.txt", content: "draft" }, action: "edit", resources: ["/workspace/a.txt"], save: ["*"] },
  edit: { input: { path: "/records/a.txt", oldString: "draft", newString: "final" }, action: "edit", resources: ["/records/a.txt"], save: ["*"] },
  glob: { input: { path: "project", pattern: "**/*.txt" }, action: "glob", resources: ["**/*.txt"], save: ["*"] },
  grep: { input: { path: "/records", pattern: "^draft" }, action: "grep", resources: ["^draft"], save: ["*"] },
};

test.each(SANDBOX_TOOL_NAMES)("uses the native action, resources and save pattern for %s", tool => {
  const { input, ...request } = nativePermissions[tool];
  expect(computerPermissionRequests(tool, translateComputerInput(tool, input, "/workspace"))).toEqual([request]);
});

test.each([
  { command: "pwd", resources: ["pwd"], save: ["pwd *"] },
  { command: "git status && echo draft", resources: ["git status", "echo draft"], save: ["git status *", "echo *"] },
  { command: "git diff || pnpm run build", resources: ["git diff", "pnpm run build"], save: ["git diff *", "pnpm run build *"] },
  { command: "  git status;  ls -a ;", resources: ["git status", "ls -a"], save: ["git status *", "ls *"] },
  { command: "cat notes.txt|grep draft", resources: ["cat notes.txt", "grep draft"], save: ["cat *", "grep *"] },
  { command: `echo 'a && b' "c || d" ';' "|" | cat`, resources: [`echo 'a && b' "c || d" ';' "|"`, "cat"], save: ["echo *", "cat *"] },
  { command: "git config user.email\npwd", resources: ["git config user.email", "pwd"], save: ["git config user.email *", "pwd *"] },
])("matches OpenCode's shell keys for $command", ({ command, resources, save }) => {
  expect(shellPermissions(command)).toEqual({ action: "shell", resources, save });
});

test.each(["echo $(pwd)", "(echo ok)", "cat <<END\nnote\nEND", "echo 'unfinished", "git status &&", "echo `pwd`", "echo >notes.txt", "if true; then echo ok; fi"])("requires approval for the entire raw command: %s", command => {
  expect(shellPermissions(command)).toEqual({ action: "shell", resources: [command], save: process.platform === "win32" ? [] : [command], confirm: true });
});

test.each(["echo $(cat *.txt)", "echo $(cat data?.txt)", "echo $(cat /workspace/a.txt)", "echo \\; cat"])("does not save an ambiguous shell pattern: %s", command => {
  expect(shellPermissions(command)).toEqual({ action: "shell", resources: [command], save: [], confirm: true });
});
