import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { computerBindingChanged } from "../src/computers/messages.js";
import { nativeShellReadOnly, nativeShellUnavailable, type NativeRunInput } from "../src/computers/native-chat.js";
import { computerPermissionsSchema, nativeChatSandboxConflict } from "../src/computers/permissions.js";
import { createComputerService } from "../src/computers/service.js";
import { computerRouting } from "../src/opencode-plugins/computer-routing-v2.js";
import type { SandboxPluginContext, SandboxToolMode } from "../src/opencode-plugins/openwork-sandbox-v2.js";
import { computersFixture } from "./fixtures/computers.js";

const target = { id: `rdv_${"1".repeat(26)}`, grantId: "b77dce68-57dd-4557-9001-8600f529619a", label: "Build laptop", platform: "darwin" };
const replacementGrant = "b77dce68-57dd-4557-9001-8600f529619b";
const nativeId = `native:${target.id}`;
const sessionId = "chat";
const shell = { command: "  cd /fixture/project && printf '%s\\n' \"$(pwd)\" | cat ; exit 7\n", workdir: "/fixture/project", timeout: 2500 };
const shellResources = [shell.command, `Working directory: ${JSON.stringify(shell.workdir)}`];
const nativeResult = { output: "/fixture/project\n", truncated: true, exitCode: 7 };
let directory: string;

beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "native-chat-service-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function fixture(readOnly = false) {
  type Den = Parameters<typeof createComputerService>[1];
  const unexpected = () => { throw new Error("Native chat must not use another execution lane"); };
  const den = {
    status: vi.fn<Den["status"]>(async () => "enabled"),
    listComputers: vi.fn<Den["listComputers"]>(async () => ({ status: "enabled", computers: [] })),
    authorize: vi.fn<Den["authorize"]>(unexpected),
    sourceQueue: vi.fn<NonNullable<Den["sourceQueue"]>>(unexpected),
    nativeTargets: vi.fn(async (): Promise<Array<typeof target>> => [target]),
    runNative: vi.fn(async (_id: string, _grantId: string, _input: NativeRunInput, _signal: AbortSignal) => nativeResult),
  };
  const executor = vi.fn<NonNullable<Parameters<typeof createComputerService>[2]>>(unexpected);
  const sandbox = { execute: vi.fn(unexpected) };
  const allowNativeShell = vi.fn(async () => true);
  const readMode = vi.fn(async (): Promise<SandboxToolMode> => "off");
  const config = { ...computersFixture(directory), readOnly };
  const service = createComputerService(config, den, executor, { sandbox, allowNativeShell });
  const binding = () => service.binding(directory, sessionId);
  const select = (id = nativeId) => service.selectById(directory, sessionId, id);
  const signal = new AbortController().signal;
  async function selectedBinding() {
    const current = await binding();
    if (!current) throw new Error("Missing native binding");
    return current;
  }
  const execute = (bindingId: string, name = "shell", input: unknown = shell) => service.execute(directory, sessionId, bindingId, name, input, signal);
  const assert = vi.fn<NonNullable<SandboxPluginContext["permission"]>["assert"]>(async () => {});
  const registration = { async dispose() {} };
  const routing = computerRouting({
    options: {},
    tool: { async transform() { return registration; }, async reload() {} },
    session: { async get() { return { location: { directory } }; }, async hook() { return registration; } },
    permission: { assert, async hook() { return registration; } },
  }, {
    async status() { return (await service.status()).status; },
    binding,
    select: (_location, input) => service.select(directory, sessionId, input.computer),
    async permissions(_location, name, input) {
      const current = await binding();
      return current && computerPermissionsSchema.parse(service.permissions(current, name, input));
    },
    execute: (_location, approval, name, input, callSignal) => service.execute(directory, sessionId, approval.bindingId, name, input, callSignal),
  });
  const call = { sessionID: sessionId, signal, id: "shell-call", messageID: "shell-message" };
  const routeShell = () => routing.execute("shell", shell, call, "enabled", readMode);
  const runsOn = (computer?: string) => routing.control("off").execute(computer === undefined ? {} : { computer }, call);
  const expectNoFallback = () => {
    expect(den.authorize).not.toHaveBeenCalled();
    expect(den.sourceQueue).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
    expect(sandbox.execute).not.toHaveBeenCalled();
  };
  return { den, service, binding, select, selectedBinding, execute, assert, routeShell, runsOn, signal, config, allowNativeShell, readMode, expectNoFallback };
}

test("an explicit native selection binds the active grant and sends shell only after one-time approval", async () => {
  const f = fixture();
  expect(await f.select()).toMatchObject({ selected: true });
  const binding = await f.selectedBinding();
  expect(binding).toMatchObject({ id: nativeId, nativeGrantId: target.grantId, label: "Build laptop · Native shell", platform: "darwin" });
  const approval = computerPermissionsSchema.parse(f.service.permissions(binding, "shell", shell));
  expect(approval).toMatchObject({
    label: expect.stringContaining("Native shell"), native: true,
    requests: [{ action: "shell", resources: shellResources, save: [], confirm: true }],
  });

  const asked = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  f.assert.mockImplementationOnce(() => { asked.resolve(); return approved.promise; });
  const result = f.routeShell();
  await Promise.race([asked.promise, result]);
  expect(f.assert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    action: "shell", resources: shellResources, save: [],
    metadata: expect.objectContaining({ openworkConfirmRemoteCommand: true }),
  }));
  expect(f.den.runNative).not.toHaveBeenCalled();
  approved.resolve();
  expect(await result).toMatchObject({
    content: [{ type: "text", text: nativeResult.output }, { type: "text", text: "Exit code: 7. Output truncated." }],
    metadata: { sandbox: false, truncated: nativeResult.truncated, exitCode: nativeResult.exitCode },
  });
  expect(f.den.runNative).toHaveBeenCalledExactlyOnceWith(target.id, target.grantId, {
    command: shell.command, workdir: shell.workdir, timeoutMs: shell.timeout,
  }, f.signal);
  f.expectNoFallback();
});

test("a stale picker choice leaves the existing binding unchanged", async () => {
  const f = fixture();
  expect(await f.select()).toMatchObject({ selected: true });
  const original = await f.selectedBinding();
  f.den.nativeTargets.mockResolvedValue([]);
  expect(await f.select()).toMatchObject({ selected: false });
  expect(await f.binding()).toEqual(original);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("an invalid native ID does not reach either computer list", async () => {
  const f = fixture();
  for (const id of ["native:build", `${nativeId}\n`]) {
    await expect(f.select(id)).resolves.toMatchObject({ selected: false });
  }
  expect(await f.binding()).toBeNull();
  expect(f.den.nativeTargets).not.toHaveBeenCalled();
  expect(f.den.listComputers).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("reselecting the same native target invalidates the previous approval", async () => {
  const f = fixture();
  expect(await f.select()).toMatchObject({ selected: true });
  const { bindingId } = f.service.permissions(await f.selectedBinding(), "shell", shell);
  expect(await f.select()).toMatchObject({ selected: true });
  await expect(f.execute(bindingId)).rejects.toThrow(computerBindingChanged);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("a denied native shell approval never dispatches or falls back", async () => {
  const f = fixture();
  expect(await f.select()).toMatchObject({ selected: true });
  const declined = new Error("Shell approval declined");
  f.assert.mockRejectedValueOnce(declined);
  await expect(f.routeShell()).rejects.toBe(declined);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("revoking the bound grant while awaiting approval never runs on a replacement grant or falls back", async () => {
  const f = fixture();
  expect(await f.select()).toMatchObject({ selected: true });
  f.assert.mockImplementationOnce(async () => {
    f.den.nativeTargets.mockResolvedValue([{ ...target, grantId: replacementGrant }]);
  });
  await expect(f.routeShell()).rejects.toThrow(nativeShellUnavailable);
  expect(f.assert).toHaveBeenCalledOnce();
  expect(f.den.runNative).not.toHaveBeenCalled();
  expect(await f.selectedBinding()).toMatchObject({ nativeGrantId: target.grantId });
  await f.select();
  await expect(f.routeShell()).resolves.toMatchObject({ metadata: { exitCode: 7 } });
  expect(f.den.runNative).toHaveBeenCalledExactlyOnceWith(target.id, replacementGrant, expect.anything(), f.signal);
  f.expectNoFallback();
});

test("denied native dispatch never retries in another execution lane", async () => {
  const f = fixture();
  await f.select();
  f.den.runNative.mockRejectedValueOnce(new Error("Grant expired after discovery."));
  await expect(f.routeShell()).rejects.toThrow("Grant expired after discovery.");
  expect(f.den.runNative).toHaveBeenCalledOnce();
  f.expectNoFallback();
});

test("a binding changed during the grant lookup cannot dispatch", async () => {
  const f = fixture();
  await f.select();
  const approval = f.service.permissions(await f.selectedBinding(), "shell", shell);
  f.den.nativeTargets.mockImplementationOnce(async () => {
    await f.select(THIS_COMPUTER_ID);
    return [target];
  });
  await expect(f.execute(approval.bindingId)).rejects.toThrow(computerBindingChanged);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test.each([
  { command: "printf changed" },
  { workdir: "/fixture/other" },
  { timeout: 3000 },
])("an approval cannot be reused with changed native arguments %j", async change => {
  const f = fixture();
  await f.select();
  const { bindingId } = f.service.permissions(await f.selectedBinding(), "shell", shell);
  await expect(f.execute(bindingId, "shell", { ...shell, ...change })).rejects.toThrow(computerBindingChanged);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test.each([
  ["missing command", {}],
  ["empty command", { command: "" }],
  ["blank command", { command: " \n" }],
  ["NUL in the command", { command: "printf '\0'" }],
  ["oversized command", { command: "a".repeat(8_193) }],
  ["empty workdir", { ...shell, workdir: "" }],
  ["blank workdir", { ...shell, workdir: " " }],
  ["oversized workdir", { ...shell, workdir: "a".repeat(1_025) }],
  ["NUL in the workdir", { ...shell, workdir: "/a\0b" }],
  ["line break in the workdir", { ...shell, workdir: "/a\nb" }],
  ["timeout above two minutes", { ...shell, timeout: 120_001 }],
  ["zero timeout", { ...shell, timeout: 0 }],
  ["fractional timeout", { ...shell, timeout: 2.5 }],
  ["background execution", { ...shell, background: true }],
  ["unexpected arguments", { ...shell, unexpected: true }],
] as const)(
  "rejects %s at both native shell boundaries",
  async (_name, input) => {
    const f = fixture();
    await f.select();
    const binding = await f.selectedBinding();
    const { bindingId } = f.service.permissions(binding, "shell", shell);
    expect(() => f.service.permissions(binding, "shell", input)).toThrow();
    await expect(f.execute(bindingId, "shell", input)).rejects.toThrow();
    expect(f.den.runNative).not.toHaveBeenCalled();
    f.expectNoFallback();
  },
);

test("uses the bounded default timeout and preserves host paths and maximum-length commands", async () => {
  const f = fixture();
  f.den.nativeTargets.mockResolvedValue([{ ...target, platform: "win32" }]);
  await f.select();
  const binding = await f.selectedBinding();
  expect(binding.platform).toBe("win32");
  const command = "echo ".padEnd(8_192, "a");
  const workdir = "D:\\Work with spaces\\".padEnd(1_024, "b");
  const input = { command, workdir, background: false };
  const { bindingId } = f.service.permissions(binding, "shell", input);
  await expect(f.execute(bindingId, "shell", input)).resolves.toMatchObject({ metadata: { exitCode: 7 } });
  expect(f.den.runNative).toHaveBeenCalledExactlyOnceWith(target.id, target.grantId, { command, workdir, timeoutMs: 120_000 }, f.signal);
  f.expectNoFallback();
});

test("rejects selection and dispatch when sandbox policy requires it", async () => {
  const f = fixture();
  f.allowNativeShell.mockResolvedValue(false);
  await expect(f.select()).resolves.toEqual({ selected: false, message: nativeChatSandboxConflict });
  expect(await f.binding()).toBeNull();
  f.allowNativeShell.mockResolvedValue(true);
  await f.select();
  f.assert.mockImplementationOnce(async () => { f.allowNativeShell.mockResolvedValue(false); });
  await expect(f.routeShell()).rejects.toThrow(nativeChatSandboxConflict);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test.each([
  ["read", { path: "/fixture/notes.txt" }],
  ["write", { path: "/fixture/notes.txt", content: "draft" }],
  ["edit", { path: "/fixture/notes.txt", oldString: "draft", newString: "final" }],
  ["glob", { pattern: "**/*.txt" }],
  ["grep", { pattern: "draft" }],
  ["patch", {}],
] as const)("native bindings refuse %s both before approval and at execution", async (name, input) => {
  const f = fixture();
  expect(await f.select()).toMatchObject({ selected: true });
  const binding = await f.selectedBinding();
  expect(() => f.service.permissions(binding, name, input)).toThrow();
  const { bindingId } = f.service.permissions(binding, "shell", shell);
  await expect(f.execute(bindingId, name, input)).rejects.toThrow();
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("read-only mode refuses explicit native selection", async () => {
  const f = fixture(true);
  expect(await f.select()).toMatchObject({ selected: false });
  expect(await f.binding()).toBeNull();
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("read-only mode takes effect for a command waiting for approval", async () => {
  const f = fixture();
  await f.select();
  f.assert.mockImplementationOnce(async () => { f.config.readOnly = true; });
  await expect(f.routeShell()).rejects.toThrow(nativeShellReadOnly);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("can explicitly return to this computer even when the native feature is off", async () => {
  const f = fixture();
  await f.select();
  const { bindingId } = f.service.permissions(await f.selectedBinding(), "shell", shell);
  f.den.listComputers.mockResolvedValue({ status: "off" });
  f.den.nativeTargets.mockResolvedValue([]);
  await expect(f.execute(bindingId)).rejects.toThrow(nativeShellUnavailable);
  await expect(f.select(THIS_COMPUTER_ID)).resolves.toMatchObject({ selected: true });
  expect(await f.binding()).toBeNull();
  await expect(f.execute(bindingId)).rejects.toThrow(computerBindingChanged);
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});

test("runs_on cannot discover or auto-select a native shell by label, device ID, or picker ID", async () => {
  const f = fixture();
  expect(await f.runsOn()).not.toEqual(expect.objectContaining({
    content: [expect.objectContaining({ text: expect.stringContaining(target.label) })],
  }));
  expect(await f.binding()).toBeNull();
  for (const query of [target.label, target.id, nativeId]) {
    await f.runsOn(query);
    expect(await f.binding()).toBeNull();
  }
  expect(await f.routeShell()).toBeNull();
  expect(f.assert).not.toHaveBeenCalled();
  expect(f.den.runNative).not.toHaveBeenCalled();
  f.expectNoFallback();
});
