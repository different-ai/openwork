import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { THIS_COMPUTER_ID, nativePromptSchema } from "@openwork/types/computer-picker";
import { listedComputerSchema } from "@openwork/types/den/computers";
import { computerBindingChanged } from "../src/computers/messages.js";
import { nativeShellReadOnly, nativeShellUnavailable, type NativeRunInput } from "../src/computers/native-chat.js";
import { computerPermissionsSchema, nativeChatSandboxConflict } from "../src/computers/permissions.js";
import { createComputerService } from "../src/computers/service.js";
import { computerRouting } from "../src/opencode-plugins/computer-routing-v2.js";
import type { SandboxPluginContext, SandboxToolMode } from "../src/opencode-plugins/openwork-sandbox-v2.js";
import { computersFixture } from "./fixtures/computers.js";
import { nativeAccess } from "../src/computers/native-access.js";
import { answerNativePrompt, waitForNativeDecision } from "../src/computers/native-decisions.js";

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
  const applyRename = vi.fn(async () => {});
  const den = {
    prepareRename: vi.fn(async () => ({ previous: target.label, apply: applyRename })),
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
    async permissions(location, name, input, _signal, prior) {
      if (prior) await waitForNativeDecision(prior);
      const approval = await service.routePermissions(directory, sessionId, name, input, location.taskId);
      return approval && computerPermissionsSchema.parse(approval);
    },
    execute: (location, approval, name, input, callSignal) => service.execute(directory, sessionId, approval.bindingId, name, input, callSignal, {
      ...approval, promptId: approval.nativePrompt?.id, taskId: location.taskId,
    }),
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
  const jobs = (jobs: unknown[]) => routing.control("off").execute({ jobs }, call);
  const change = (computer: string, renameTo?: string) => routing.control("off").execute({ change: { computer, renameTo } }, call);
  return { den, service, routing, binding, select, selectedBinding, execute, assert, routeShell, runsOn, jobs, signal, config, allowNativeShell, readMode, expectNoFallback, change, applyRename, executor };
}

test("switch and rename always request consent and reject a replaced grant or a changed device name", async () => {
  const f = fixture();
  f.assert.mockRejectedValueOnce(new Error("Declined"));
  await expect(f.change(nativeId)).rejects.toThrow("Declined");
  expect(await f.binding()).toBeNull();
  f.assert.mockImplementationOnce(async () => { f.den.nativeTargets.mockResolvedValue([{ ...target, grantId: replacementGrant }]); });
  await expect(f.change(nativeId)).rejects.toThrow(computerBindingChanged);
  expect(await f.binding()).toBeNull();
  await f.change(nativeId);
  expect(await f.binding()).toMatchObject({ id: nativeId, nativeGrantId: replacementGrant });
  f.assert.mockImplementationOnce(async () => { f.den.prepareRename.mockResolvedValueOnce({ previous: "Another", apply: f.applyRename }); });
  await expect(f.change(target.id, "Workshop")).rejects.toThrow(computerBindingChanged);
  expect(f.applyRename).not.toHaveBeenCalled();
  await f.change(target.id, "Workshop");
  expect(f.applyRename).toHaveBeenCalledOnce();
  expect(await f.binding()).toMatchObject({ id: nativeId, label: "Workshop · Native shell" });
  expect(f.assert.mock.calls.map(([req]) => req.action)).toEqual(["switch_computer", "switch_computer", "switch_computer", "rename_computer", "rename_computer"]);
  expect(f.den.runNative).not.toHaveBeenCalled();
});

test("two one-off commands overlap, stay on the named hosts, and leave this chat local", async () => {
  const f = fixture();
  const second = { ...target, id: `rdv_${"2".repeat(26)}`, label: "Windows PC", grantId: replacementGrant, platform: "win32" };
  f.den.nativeTargets.mockResolvedValue([target, second]);
  const release = Promise.withResolvers<void>();
  f.den.runNative.mockImplementation(async id => {
    if (id === target.id) await release.promise;
    else release.resolve();
    return { output: id, exitCode: 0, truncated: false };
  });
  const results = await f.jobs([{ computer: nativeId, command: "pwd" }, { computer: `native:${second.id}`, command: "ver" }]);
  expect(JSON.stringify(results)).toContain(second.label);
  expect(f.den.runNative.mock.calls.map(([id, grant, command]) => [id, grant, command.command])).toEqual([
    [target.id, target.grantId, "pwd"], [second.id, replacementGrant, "ver"],
  ]);
  expect(f.assert).toHaveBeenCalledTimes(2);
  expect(f.assert.mock.calls.map(([req]) => req.metadata.openworkConfirmRemoteCommand)).toEqual([true, true]);
  expect(await f.binding()).toBeNull();
  f.expectNoFallback();
});

test("a sandbox failure keeps its own exit status alongside a native result, with no local fallback", async () => {
  const f = fixture();
  const computer = listedComputerSchema.parse({
    id: "build", label: "Build sandbox", kind: "member_machine", provider: "openwork_desktop", ownerMemberId: "owner",
    availability: "online", state: "online", lastSeenAt: null, access: null,
    reach: { outcome: "allow", route: "checked", scope: { surface: "sandbox", folders: ["/project"] } },
  });
  f.den.listComputers.mockResolvedValue({ status: "enabled", computers: [computer] });
  f.den.sourceQueue.mockReturnValue({ async enqueue() { throw new Error("Unexpected enqueue"); }, async follow() { throw new Error("Unexpected poll"); } });
  const run = vi.fn(async () => ({ content: [{ type: "text" as const, text: "test failed" }], metadata: { sandbox: true, exitCode: 9, truncated: true } }));
  f.executor.mockReturnValue({ run });
  f.den.runNative.mockResolvedValue({ exitCode: 0, truncated: false, output: "native OK" });
  const report = await f.jobs([{ computer: "build", command: "make test", timeout: 50_000 }, { computer: nativeId, command: "pwd" }]);
  expect(report.content[0]?.text).toContain('"Build sandbox" [build] Exit code: 9. Output truncated.');
  expect(report.content[1]?.text).toContain("Exit code: 0.\nnative OK");
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: "build", call: { tool: "shell", input: { command: "make test", cwd: "/project", timeoutMs: 50_000 } } }), expect.anything());
  expect(f.den.runNative).toHaveBeenCalledOnce();
  expect(await f.binding()).toBeNull();
});

test("a grant replacement between the prompt and dispatch cannot receive the old job", async () => {
  const f = fixture();
  f.assert.mockImplementation(async () => { f.den.nativeTargets.mockResolvedValue([{ ...target, grantId: replacementGrant }]); });
  const result = await f.jobs([{ computer: nativeId, command: "pwd" }]);
  expect(JSON.stringify(result)).toContain(computerBindingChanged);
  expect(f.den.runNative).not.toHaveBeenCalled();
});

test("inline Auto waits for acceptance, remembers this command for one task and expires at the next prompt", async () => {
  const f = fixture();
  f.den.runNative.mockResolvedValue({ output: "ok", exitCode: 0, truncated: false });
  const job = { computer: nativeId, command: "make check" };
  const prepare = (taskId?: string) => f.service.routePermissions(directory, sessionId, "run_on", job, taskId);
  const approval = await prepare("first");
  if (!approval?.nativePrompt) throw new Error("Expected a scoped prompt");
  const prompt = approval.nativePrompt;
  const decision = { requestId: "per_check", mode: "auto" as const, duration: "task" as const, prompt };
  const reply = Promise.withResolvers<boolean>();
  const accepted = answerNativePrompt(decision, () => reply.promise);
  expect(await answerNativePrompt(decision, async () => true)).toBe(false);
  const run = f.service.execute(directory, sessionId, approval.bindingId, "run_on", job, f.signal, {
    promptId: prompt.id, taskId: "first", accessVersion: prompt.version,
  });
  expect((await prepare("first"))?.autoRevision).toBeUndefined();
  expect(f.den.runNative).not.toHaveBeenCalled();
  reply.resolve(true);
  expect(await accepted).toBe(true);
  await run;
  expect(f.den.runNative).toHaveBeenCalledOnce();
  const repeat = await prepare("first");
  expect(repeat?.autoRevision).toBeTruthy();
  expect((await prepare("next"))?.autoRevision).toBeUndefined();
  expect((await prepare())?.autoRevision).toBeUndefined();
  if (!repeat) throw new Error("Expected the approved repeat");
  await expect(f.service.execute(directory, sessionId, repeat.bindingId, "run_on", job, f.signal, {
    ...repeat, taskId: "next",
  })).rejects.toThrow(computerBindingChanged);
  const access = nativeAccess(directory, sessionId, nativeId, target.grantId);
  access.set({ mode: "ask", duration: "chat", version: access.describe().accessVersion });
  expect((await prepare("first"))?.autoRevision).toBeUndefined();
  expect(await f.binding()).toBeNull();
});

test("same-host jobs pick up an inline decision without waiting for the first command to finish", async () => {
  const f = fixture();
  f.routing.beginTask(sessionId);
  let accepted: Promise<boolean> | undefined;
  f.assert.mockImplementationOnce(async ({ metadata }) => {
    const prompt = nativePromptSchema.parse(metadata.nativePrompt);
    accepted = answerNativePrompt({ prompt, requestId: "per_first", mode: "reads", duration: "task" }, async () => true);
  });
  const release = Promise.withResolvers<void>();
  f.den.runNative.mockImplementation(async (_device, _grant, input) => {
    if (input.command === "make check") await release.promise;
    else release.resolve();
    return nativeResult;
  });
  await f.jobs(["make check", "pwd"].map(command => ({ computer: nativeId, command })));
  expect(await accepted).toBe(true);
  expect(f.assert.mock.calls.map(([request]) => request.metadata.openworkConfirmRemoteCommand)).toEqual([true, undefined]);
  expect(f.den.runNative).toHaveBeenCalledTimes(2);
  f.routing.beginTask(sessionId);
  await f.jobs([{ computer: nativeId, command: "pwd" }]);
  expect(f.assert.mock.calls.at(-1)?.[0].metadata.openworkConfirmRemoteCommand).toBe(true);
});

test("a pending decision cannot attach to a different command or task on the same device", async () => {
  const f = fixture();
  await f.select();
  for (const swap of ["command", "task"]) {
    const input = swap === "command" ? { command: "another" } : shell;
    const first = await f.service.routePermissions(directory, sessionId, "shell", shell, "first");
    const other = await f.service.routePermissions(directory, sessionId, "shell", input, "first");
    if (!first?.nativePrompt || !other) throw new Error("Expected two requests");
    const prompt = first.nativePrompt;
    const outcome = answerNativePrompt({ requestId: "per_original", prompt, mode: "full", duration: "chat" }, async () => true);
    await expect(f.service.execute(directory, sessionId, other.bindingId, "shell", input, f.signal, {
      taskId: swap === "task" ? "another" : "first", promptId: prompt.id, accessVersion: prompt.version,
    })).rejects.toThrow(computerBindingChanged);
    expect(await outcome).toBe(false);
  }
  expect(f.den.runNative).not.toHaveBeenCalled();
});

test("a failed reply, a replaced grant and a policy change cannot leave Full access behind", async () => {
  const f = fixture();
  await f.select();
  const access = nativeAccess(directory, sessionId, nativeId, target.grantId);
  for (const failure of ["reply", "sharing", "policy"]) {
    const approval = await f.service.routePermissions(directory, sessionId, "shell", shell);
    if (!approval?.nativePrompt) throw new Error("Expected a native prompt");
    const prompt = approval.nativePrompt;
    const result = Promise.withResolvers<boolean>();
    const answered = answerNativePrompt({ requestId: "per_test", prompt, mode: "full", duration: "chat" }, () => result.promise);
    if (failure === "sharing") f.den.nativeTargets.mockResolvedValueOnce([{ ...target, grantId: replacementGrant }]);
    if (failure === "policy") f.allowNativeShell.mockResolvedValueOnce(false);
    const dispatched = f.service.execute(directory, sessionId, approval.bindingId, "shell", shell, f.signal, {
      promptId: prompt.id, accessVersion: prompt.version,
    });
    result.resolve(failure !== "reply");
    expect(await answered).toBe(false);
    await expect(dispatched).rejects.toThrow();
    expect(access.describe().accessMode).toBe("ask");
  }
  expect(f.den.runNative).not.toHaveBeenCalled();
});

test("Auto remembers only an approved successful exact command in that chat; revocation cancels pending passes", async () => {
  const f = fixture();
  f.den.runNative.mockResolvedValue({ output: "ok", exitCode: 0, truncated: false });
  const access = nativeAccess(directory, sessionId, nativeId, target.grantId);
  const version = access.describe().accessVersion;
  expect(access.set({ version, mode: "auto", duration: "15m" })).toBe(true);
  expect(access.set({ version, mode: "full", duration: "chat" })).toBe(false);
  const job = { computer: nativeId, command: "pnpm test" };
  await f.jobs([job]);
  expect(f.assert.mock.calls[0]?.[0].metadata.openworkConfirmRemoteCommand).toBe(true);
  const permissions = (chat: string, body: unknown) => f.service.routePermissions(directory, chat, "run_on", body);
  const approved = await permissions(sessionId, job);
  expect(approved?.autoRevision).toBeTruthy();
  expect((await permissions("other", job))?.autoRevision).toBeUndefined();
  expect((await permissions(sessionId, { ...job, workdir: "/tmp" }))?.autoRevision).toBeUndefined();
  expect((await permissions(sessionId, { ...job, command: "pwd; pnpm test" }))?.autoRevision).toBeUndefined();
  expect(access.set({ version: access.describe().accessVersion, mode: "ask", duration: "chat" })).toBe(true);
  await expect(f.service.execute(directory, sessionId, approved!.bindingId, "run_on", job, f.signal, approved!)).rejects.toThrow(computerBindingChanged);
  expect(f.den.runNative).toHaveBeenCalledTimes(1);
});

test("a refusal on one of two same-name computers does not mask the other result or change the chat", async () => {
  const f = fixture();
  await f.select();
  const before = await f.binding();
  const second = { ...target, id: `rdv_${"2".repeat(26)}`, grantId: replacementGrant };
  f.den.nativeTargets.mockResolvedValue([target, second]);
  f.assert.mockImplementation(async ({ resources }) => { if (resources.includes("pwd")) throw new Error("Declined"); });
  const result = await f.jobs([{ computer: nativeId, command: "pwd" }, { computer: `native:${second.id}`, command: "make" }]);
  expect(f.assert.mock.calls.map(([req]) => req.metadata.computer)).toEqual([
    "Build laptop · Native shell (…111111)", "Build laptop · Native shell (…222222)",
  ]);
  expect(JSON.stringify(result)).toContain("Declined");
  expect(JSON.stringify(result)).toContain("Exit code: 7");
  expect(f.den.runNative.mock.calls.map(call => call[0])).toEqual([second.id]);
  expect(await f.binding()).toEqual(before);
  await expect(f.jobs([{ computer: nativeId, command: "pwd" }, { computer: target.id, command: "pwd" }])).rejects.toThrow("one command");
});

test("native text reads check both file and shell permissions, quoting the exact path", async () => {
  const f = fixture();
  const path = "/work/it's here.txt";
  await f.jobs([{ computer: nativeId, readFile: path }]);
  expect(f.assert.mock.calls.map(([req]) => req.action)).toEqual(["read", "shell"]);
  expect(f.den.runNative.mock.calls[0]?.[2].command).toBe("/bin/cat '/work/it'\\''s here.txt'");
  f.den.nativeTargets.mockResolvedValue([{ ...target, platform: "win32" }]);
  await f.jobs([{ computer: nativeId, readFile: "C:\\Work\\%USERPROFILE%\\report.txt" }]);
  expect(f.den.runNative).toHaveBeenCalledTimes(1);
  f.assert.mockRejectedValueOnce(new Error("File denied"));
  await f.jobs([{ computer: nativeId, readFile: "C:\\Work\\report.txt" }]);
  expect(f.den.runNative).toHaveBeenCalledTimes(1);
});

test("extended jobs require host support, recheck file policy, and isolate private shells by approval", async () => {
  const f = fixture();
  const session = { computer: nativeId, command: "pwd", session: "start" };
  const edit = { computer: nativeId, editFile: { path: "/work/file", oldString: "old", newString: "new" } };
  const long = { computer: nativeId, command: "make", timeout: 600_000, background: true };
  for (const job of [session, edit, long]) expect(JSON.stringify(await f.jobs([job]))).toContain("Update OpenWork");
  const extended = { ...target, extended: true as const };
  f.den.nativeTargets.mockResolvedValue([extended]);
  await f.jobs([session]);
  expect(f.assert.mock.calls[0]?.[0].metadata.openworkConfirmRemoteCommand).toBe(true);
  expect(f.den.runNative.mock.calls[0]?.[2].session?.action).toBe("start");
  f.assert.mockClear();
  f.den.runNative.mockClear();
  expect(f.den.runNative).not.toHaveBeenCalled();
  const access = nativeAccess(directory, sessionId, nativeId, target.grantId);
  access.set({ mode: "full", duration: "15m", version: access.describe().accessVersion });
  const key = access.describe().accessVersion;
  f.assert.mockRejectedValueOnce(new Error("File edit denied"));
  expect(JSON.stringify(await f.jobs([edit]))).toContain("File edit denied");
  expect(f.assert.mock.calls[0]?.[0]).toMatchObject({ action: "edit", resources: [edit.editFile.path] });
  expect(f.den.runNative).not.toHaveBeenCalled();
  await f.jobs([session]);
  await f.jobs([long]);
  expect(f.den.runNative.mock.calls.map(call => call[2])).toEqual([
    { command: "pwd", timeoutMs: 120_000, session: { key, action: "start" } },
    { command: "make", timeoutMs: 600_000 },
  ]);
  const resume = { ...session, session: "resume" };
  const approval = await f.service.routePermissions(directory, sessionId, "run_on", resume);
  access.set({ mode: "full", duration: "hour", version: key });
  await expect(f.service.execute(directory, sessionId, approval!.bindingId, "run_on", resume, f.signal, approval!)).rejects.toThrow(computerBindingChanged);
  expect(f.den.runNative).toHaveBeenCalledTimes(2);
  f.service.close();
});

test("durable access survives reload only for the exact chat and grant and can be revoked", async () => {
  const access = nativeAccess(directory, sessionId, nativeId, target.grantId, directory);
  expect(access.set({ mode: "full", duration: "persistent", version: access.describe().accessVersion })).toBe(true);
  vi.resetModules();
  const { nativeAccess: reload } = await import("../src/computers/native-access.js");
  const restored = reload(directory, sessionId, nativeId, target.grantId, directory);
  expect(restored.describe()).toMatchObject({ accessMode: "full", accessPersistent: true });
  expect(reload(directory, sessionId, nativeId, replacementGrant, directory).describe().accessMode).toBe("ask");
  expect(reload(directory, "other", nativeId, target.grantId, directory).describe().accessMode).toBe("ask");
  expect(restored.set({ mode: "ask", duration: "chat", version: restored.describe().accessVersion })).toBe(true);
  expect(access.describe().accessMode).toBe("ask");
});

test("a background job can be followed and stopped only in its original chat and grant", async () => {
  const f = fixture();
  f.den.runNative.mockImplementation((_id, _grant, _input, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Stopped")), { once: true });
  }));
  const result = await f.jobs([{ computer: nativeId, command: "make test", background: true }]);
  const id = JSON.stringify(result).match(/Run ID: ([a-f0-9-]+)/)?.[1];
  expect(id).toBeTruthy();
  const follow = (chat: string, cancel = false) => f.service.follow(directory, chat, id!, cancel);
  await expect(follow(sessionId)).resolves.toContain("Running");
  await expect(follow("another", true)).rejects.toThrow("no longer available");
  f.den.nativeTargets.mockResolvedValueOnce([{ ...target, grantId: replacementGrant }]);
  await expect(follow(sessionId, true)).rejects.toThrow("no longer available");
  const signal = f.den.runNative.mock.calls[0]![3];
  expect(signal.aborted).toBe(false);
  await expect(follow(sessionId, true)).resolves.toContain("Stop requested");
  expect(signal.aborted).toBe(true);
  expect(f.den.runNative).toHaveBeenCalledOnce();
});

test("checks expire and cannot be revived by a stale dialog; Full access still checks policy", async () => {
  const f = fixture();
  const access = nativeAccess(directory, sessionId, nativeId, target.grantId);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const version = access.describe().accessVersion;
    expect(access.set({ mode: "reads", duration: "15m", version })).toBe(true);
    const job = { computer: nativeId, command: "pwd" };
    const pending = await f.service.routePermissions(directory, sessionId, "run_on", job);
    expect(pending?.autoRevision).toBeTruthy();
    expect(access.auto("darwin", { command: "pwd && make", timeoutMs: 10 })).toBeUndefined();
    clock.mockReturnValue(now + 900_000);
    await expect(f.service.execute(directory, sessionId, pending!.bindingId, "run_on", job, f.signal, pending!)).rejects.toThrow(computerBindingChanged);
    expect((await f.service.routePermissions(directory, sessionId, "run_on", job))?.autoRevision).toBeUndefined();
    expect(access.set({ mode: "full", duration: "chat", version })).toBe(false);
    expect(access.set({ mode: "full", duration: "chat", version: access.describe().accessVersion })).toBe(true);
    f.assert.mockRejectedValueOnce(new Error("Policy denied"));
    expect(JSON.stringify(await f.jobs([{ ...job, command: "make test" }]))).toContain("Policy denied");
    expect(f.assert.mock.calls[0]?.[0].metadata.openworkConfirmRemoteCommand).toBeUndefined();
    expect(f.den.runNative).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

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
  ["oversized command", { command: "a".repeat(96_001) }],
  ["empty workdir", { ...shell, workdir: "" }],
  ["blank workdir", { ...shell, workdir: " " }],
  ["oversized workdir", { ...shell, workdir: "a".repeat(1_025) }],
  ["NUL in the workdir", { ...shell, workdir: "/a\0b" }],
  ["line break in the workdir", { ...shell, workdir: "/a\nb" }],
  ["timeout beyond timer range", { ...shell, timeout: 2_147_483_647 }],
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
