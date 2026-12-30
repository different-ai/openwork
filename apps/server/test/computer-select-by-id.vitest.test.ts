import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { computerListResponseSchema, computerToolCallSchema, listedComputerSchema, type ListedComputer } from "@openwork/types/den/computers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { createFakeProvider } from "../../../packages/sandbox/src/testing/fake-provider.js";
import { computersConnecting, computersUnavailable } from "../src/computers/den.js";
import { computerInteractions } from "../src/computers/interactions.js";
import { createComputerService } from "../src/computers/service.js";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";
import { openRuntimeSqliteDatabase, runtimeDbPath } from "../src/runtime-db.js";
import type { SandboxToolResult } from "../src/sandbox-tool-host.js";
import { createSandboxToolsBridge } from "../src/sandbox-tools-bridge.js";
import { computersFixture } from "./fixtures/computers.js";

const vm = {
  id: "build-first", label: "Build box", kind: "registered_vm", provider: "daytona", ownerMemberId: "fixture-owner",
  availability: "online", state: "ready", lastSeenAt: null, access: null,
  reach: { outcome: "allow", route: "checked", scope: { surface: "whole_vm", folders: ["/workspace"] } },
};
const offline = {
  ...vm, id: "travel", label: "Travel MacBook", kind: "member_machine", provider: "openwork_desktop", state: "offline", availability: "offline",
  reach: { outcome: "allow", route: "checked", scope: { surface: "sandbox", folders: ["/notes"] } },
};
const refusal = "Studio Mac isn't shared with you.";
const { computers } = computerListResponseSchema.parse({ computers: [vm, { ...vm, id: "build-second" }, { ...vm, id: "scratch", label: "Scratch VM" }, offline, {
  ...offline, id: "private", label: "Studio Mac", state: "online", availability: "online",
  reach: { outcome: "refuse", layer: "computer", code: "computer_not_allowed", message: refusal, changeableBy: "computer_owner" },
}] });
const localResult: SandboxToolResult = { content: [{ type: "text", text: "Local sandbox result" }], metadata: { sandbox: true, truncated: false } };
const clearResult = { selected: true, message: "This chat now runs on this computer." };

function denFixture(self: ListedComputer | null = null) {
  type Den = Parameters<typeof createComputerService>[1];
  return {
    status: vi.fn<Den["status"]>(async () => "enabled"),
    listComputers: vi.fn<Den["listComputers"]>(async () => ({ status: "enabled", computers, self })),
    authorize: vi.fn<Den["authorize"]>(async () => { throw new Error("Den authorization must not be reached"); }),
    sourceQueue: vi.fn<NonNullable<Den["sourceQueue"]>>(() => ({
      async enqueue() { throw new Error("No command should be queued"); },
      async follow() { throw new Error("No command should be followed"); },
    })),
  };
}

let temp: string;
beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), "computer-select-by-id-")); });
afterEach(async () => { vi.restoreAllMocks(); await rm(temp, { recursive: true, force: true }); });

test("same labels remain ambiguous but an exact ID binds only its computer", async () => {
  const den = denFixture();
  const service = createComputerService(computersFixture(temp), den);
  expect(await service.listComputers()).toEqual({ status: "enabled", computers, self: null });
  expect(await service.select(temp, "chat", "Build box")).toMatch(/^More than one computer matches:/);
  expect(await service.binding(temp, "chat")).toBeNull();
  expect(await service.selectById(temp, "chat", "build-second")).toEqual({ selected: true, message: "This chat now runs on Build box (Ready). Work starts in /workspace there." });
  expect(await service.binding(temp, "chat")).toMatchObject({ id: "build-second" });
  expect(await service.selectById(temp, "chat", "Build box")).toEqual({ selected: false, message: "That computer is no longer available to you." });
  expect(await service.binding(temp, "chat")).toMatchObject({ id: "build-second" });
  expect(den.authorize).not.toHaveBeenCalled();
});

test("refused and offline computers explain why and leave the prior binding untouched", async () => {
  const touch = vi.fn(async () => {});
  const service = createComputerService(computersFixture(temp), denFixture(), undefined, { interactions: { touch } });
  await service.selectById(temp, "chat", "build-first");
  const binding = await service.binding(temp, "chat");
  expect(binding).not.toBeNull();
  const offlineMessage = "Travel MacBook is offline and has not been seen yet. Nothing ran there.";
  for (const [id, message, code] of [["private", refusal, "computer_not_allowed"], ["travel", offlineMessage, "offline"]]) {
    const listed = computers.find(computer => computer.id === id);
    if (!listed) throw new Error("Missing listed computer fixture");
    expect(service.unavailable(listed)).toEqual({ reason: message, code });
    expect(await service.selectById(temp, "chat", id)).toEqual({ selected: false, message });
    expect(await service.select(temp, "chat", listed.label)).toBe(message);
    expect(await service.binding(temp, "chat")).toEqual(binding);
  }
  expect(touch).toHaveBeenCalledExactlyOnceWith("build-first");
});

test.each([
  {
    target: { ...offline, id: "laptop", label: "Work laptop", state: "online", availability: "online" },
    code: "connecting", message: computersConnecting,
  },
  {
    target: {
      ...offline, id: "laptop", label: "Work laptop", state: "online", availability: "online",
      reach: { outcome: "allow", route: "direct", scope: null },
    },
    code: "unsupported", message: "Work laptop can't take work from other computers yet.",
  },
  {
    target: { ...vm, id: "scratch", label: "Scratch VM", provider: "other" },
    code: "unsupported", message: "Scratch VM can't take work from other computers yet.",
  },
  {
    target: { ...vm, id: "scratch", label: "Scratch VM", reach: { outcome: "allow", route: "direct", scope: null } },
    code: "computer_not_allowed", message: "I can't use Scratch VM without its owner's approval to access the entire computer.",
  },
])("uses the same reason for listing and refusing selection ($target.label, $code)", async ({ target, code, message }) => {
  const listed = listedComputerSchema.parse(target);
  const den = denFixture();
  den.listComputers.mockResolvedValue({ status: "enabled", computers: [listedComputerSchema.parse(vm), listed] });
  if (code === "connecting") den.sourceQueue.mockReturnValue(null);
  const service = createComputerService(computersFixture(temp), den);
  expect(await service.selectById(temp, "chat", vm.id)).toMatchObject({ selected: true });
  const binding = await service.binding(temp, "chat");
  expect(binding).toMatchObject({ id: vm.id });

  expect(service.unavailable(listed)).toEqual({ reason: message, code });
  expect(await service.selectById(temp, "chat", listed.id)).toEqual({ selected: false, message });
  expect(await service.select(temp, "chat", listed.label)).toBe(message);
  expect(await service.binding(temp, "chat")).toEqual(binding);
});

test("choosing this computer by its reserved ID or its listed ID clears the binding and counts as using it", async () => {
  const touch = vi.fn(async () => {});
  const self = computers.find(computer => computer.id === "travel");
  if (!self) throw new Error("Missing self fixture");
  const service = createComputerService(computersFixture(temp), denFixture(self), undefined, { interactions: { touch } });
  for (const id of [THIS_COMPUTER_ID, self.id]) {
    await service.selectById(temp, "chat", "build-first");
    expect(await service.selectById(temp, "chat", id)).toEqual(clearResult);
    expect(await service.binding(temp, "chat")).toBeNull();
  }
  expect(touch.mock.calls.map(([id]) => id)).toEqual(["build-first", THIS_COMPUTER_ID]);
});

test.each(["off", "unavailable"] as const)("the Den list must be enabled even for reserved IDs (%s)", async status => {
  const den = denFixture();
  den.listComputers.mockResolvedValue({ status });
  const execute = vi.fn(async () => localResult);
  const service = createComputerService(computersFixture(temp), den, undefined, { sandbox: { execute } });
  for (const id of [LOCAL_SANDBOX_ID, THIS_COMPUTER_ID, "build-first"]) {
    await expect(service.selectById(temp, "chat", id)).rejects.toThrow(computersUnavailable);
  }
  expect(await service.binding(temp, "chat")).toBeNull();
});

test.each([false, true])("a bound local sandbox receives the prepared call without Den (read-only: %s)", async readOnly => {
  const den = denFixture();
  const execute = vi.fn(async () => localResult);
  const touch = vi.fn(async () => {});
  const service = createComputerService({ ...computersFixture(temp), readOnly }, den, undefined, { sandbox: { execute }, interactions: { touch } });
  expect(await service.selectById(temp, "chat", LOCAL_SANDBOX_ID)).toMatchObject({ selected: true });
  const binding = await service.binding(temp, "chat");
  if (!binding) throw new Error("Missing local sandbox binding");
  expect(binding).toMatchObject({
    id: LOCAL_SANDBOX_ID, label: "Local sandbox", provider: LOCAL_SANDBOX_PROVIDER, folder: temp,
    shares: { surface: "sandbox", folders: [temp], writableFolders: readOnly ? [] : [temp] },
  });
  expect(touch).toHaveBeenCalledExactlyOnceWith(LOCAL_SANDBOX_ID);
  const input = { pattern: "**/*.md", hidden: true, limit: 5 };
  const signal = new AbortController().signal;
  const { bindingId } = service.permissions(binding, "glob", input);
  expect(await service.execute(temp, "chat", bindingId, "glob", input, signal)).toEqual(localResult);
  expect(execute).toHaveBeenCalledExactlyOnceWith(temp, { tool: "glob", input: { ...input, path: temp } }, { sessionID: "chat", signal });
  expect(den.authorize).not.toHaveBeenCalled();
  expect(den.sourceQueue).not.toHaveBeenCalled();
  expect(den.listComputers).toHaveBeenCalledTimes(1);
});

test("a local sandbox is not selectable without an executor or for an invalid project folder", async () => {
  const den = denFixture();
  const withoutSandbox = createComputerService(computersFixture(temp), den);
  expect(await withoutSandbox.selectById(temp, "chat", LOCAL_SANDBOX_ID)).toEqual({ selected: false, message: "The local sandbox isn't available on this computer." });
  const execute = vi.fn(async () => localResult);
  const withSandbox = createComputerService(computersFixture(temp), den, undefined, { sandbox: { execute } });
  expect(await withSandbox.selectById("relative/path", "chat", LOCAL_SANDBOX_ID)).toEqual({ selected: false, message: "The local sandbox can't open this project folder." });
  expect(await withSandbox.binding("relative/path", "chat")).toBeNull();
});

test("the real local runtime enforces admission for both routed and direct searches", async () => {
  const workspace = join(temp, "workspace");
  await mkdir(workspace);
  const config = { ...computersFixture(workspace, temp), workspaces: [{ id: "fixture-workspace", path: workspace, name: "Workspace", preset: "starter", workspaceType: "local" }] };
  let enabled = false;
  const onRun = vi.fn(() => ({ stdout: "notes.md", stderr: "", exitCode: 0 }));
  const provider = createFakeProvider({ onRun });
  const construct = vi.fn(async () => provider);
  const runtime = createLocalSandboxRuntime(config, {
    access: async () => ({ enabled, scope: "fixture" }), settings: async () => ({ useSandbox: false, forceSandbox: false }),
    externalDirectories: async () => ({}), provider: construct,
  });
  const call = computerToolCallSchema.parse({ tool: "glob", input: { path: workspace, pattern: "*.md", hidden: true, limit: 3 } });
  const options = { sessionID: "chat", signal: new AbortController().signal };
  try {
    await expect(runtime.executeComputerCall(workspace, call, options)).rejects.toThrow("disabled");
    await expect(runtime.execute(workspace, call.tool, call.input, options)).rejects.toThrow("disabled");
    expect(construct).not.toHaveBeenCalled();
    enabled = true;
    expect(await runtime.status(workspace)).toEqual({ mode: "off" });
    const pickerService = createComputerService(config, denFixture(), undefined, { sandbox: { execute: runtime.executeComputerCall } });
    expect(await pickerService.selectById(workspace, "chat", LOCAL_SANDBOX_ID)).toMatchObject({ selected: true });
    const bridge = await createSandboxToolsBridge(config, runtime);
    try {
      const request = (operation: string, bindingId?: string) => fetch(bridge.url, {
        method: "POST", headers: { authorization: `Bearer ${bridge.token}` },
        body: JSON.stringify({ operation, bindingId, directory: workspace, sessionId: "chat", name: call.tool, input: call.input }),
      });
      const permission = await request("computer-permissions");
      expect(permission.status).toBe(200);
      const { approval } = z.object({ approval: z.object({ bindingId: z.string() }) }).parse(await permission.json());
      const execution = await request("computer-execute", approval.bindingId);
      expect(execution.status).toBe(200);
      expect(await execution.json()).toMatchObject({ result: { content: [{ text: "notes.md" }] } });
    } finally { await bridge.close(); }
    // Search reads one extra row to detect truncation at the requested limit.
    expect(onRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ command: expect.stringContaining("head -n '4'") }));
    enabled = false;
    await expect(runtime.execute(workspace, call.tool, call.input, options)).rejects.toThrow("disabled");
    expect(onRun).toHaveBeenCalledTimes(1);
  } finally { await runtime.close(); }
});

test("binds by name and ID and records successful executions at most once a minute per computer", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const touch = vi.fn(async (_id: string) => {});
  const execute = vi.fn(async () => localResult);
  const service = createComputerService(computersFixture(temp), denFixture(), undefined, { sandbox: { execute }, interactions: { touch } });
  expect(await service.select(temp, "chat", "Scratch VM")).toBe("This chat now runs on Scratch VM (Ready). Work starts in /workspace there.");
  await service.selectById(temp, "chat", "build-second");
  await service.selectById(temp, "chat", LOCAL_SANDBOX_ID);
  const binding = await service.binding(temp, "chat");
  if (!binding) throw new Error("Missing local sandbox binding");
  const input = { command: "pwd" };
  const signal = new AbortController().signal;
  const { bindingId } = service.permissions(binding, "shell", input);
  const run = () => service.execute(temp, "chat", bindingId, "shell", input, signal);
  now += 59_999;
  await run();
  expect(touch.mock.calls.map(([id]) => id)).toEqual(["scratch", "build-second", LOCAL_SANDBOX_ID]);
  now += 1;
  execute.mockRejectedValueOnce(new Error("Sandbox failed"));
  await expect(run()).rejects.toThrow("Sandbox failed");
  expect(touch).toHaveBeenCalledTimes(3);
  await run();
  await run();
  expect(touch).toHaveBeenCalledTimes(4);
  expect(touch).toHaveBeenLastCalledWith(LOCAL_SANDBOX_ID);
});

test("a throwing activity callback cannot break selection", async () => {
  const touch = vi.fn(() => { throw new Error("Could not save activity"); });
  const service = createComputerService(computersFixture(temp), denFixture(), undefined, { interactions: { touch } });
  expect(await service.selectById(temp, "chat", "build-first")).toMatchObject({ selected: true });
  expect(await service.binding(temp, "chat")).toMatchObject({ id: "build-first" });
  expect(touch).toHaveBeenCalledExactlyOnceWith("build-first");
});

test("the activity store shares writes, throttles per ID, and ignores malformed entries or JSON", async () => {
  const config = computersFixture(temp);
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const store = computerInteractions(config, () => now);
  const reopened = computerInteractions({ ...config }, () => now);
  expect(await store.read()).toEqual({});
  const first = new Date(now).toISOString();
  await Promise.all([store.touch("build-first"), reopened.touch(LOCAL_SANDBOX_ID)]);
  now += 59_999;
  await reopened.touch("build-first");
  expect(await store.read()).toEqual({ "build-first": first, [LOCAL_SANDBOX_ID]: first });
  now += 1;
  await store.touch("build-first");
  expect(await reopened.read()).toEqual({ "build-first": new Date(now).toISOString(), [LOCAL_SANDBOX_ID]: first });
  const runtime = await openRuntimeSqliteDatabase(runtimeDbPath(config));
  try {
    const update = runtime.sqlite.prepare("UPDATE computer_interactions SET interactions_json = ?");
    update.run(JSON.stringify({ "build-first": first, invalid: "not a timestamp", broken: [first] }));
    expect(await store.read()).toEqual({ "build-first": first });
    update.run("{");
    expect(await store.read()).toEqual({});
    await store.touch(LOCAL_SANDBOX_ID);
    expect(await store.read()).toEqual({ [LOCAL_SANDBOX_ID]: new Date(now).toISOString() });
  } finally { runtime.close(); }
});
