import {
  LOCAL_SANDBOX_ID,
  LOCAL_SANDBOX_PROVIDER,
  THIS_COMPUTER_ID,
  sessionComputerStateSchema,
} from "@openwork/types/computer-picker";
import { listedComputerSchema } from "@openwork/types/den/computers";
import { afterEach, expect, test, vi } from "vitest";
import { computersConnecting } from "../src/computers/den.js";
import * as interactionsModule from "../src/computers/interactions.js";
import { createComputerPicker, defaultComputerPicker, routedComputerList } from "../src/computers/picker.js";
import { createComputerService } from "../src/computers/service.js";
import { localSandboxRuntime } from "../src/local-sandbox-runtime.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { computersFixture } from "./fixtures/computers.js";

afterEach(() => { vi.restoreAllMocks(); });

type Dependencies = Parameters<typeof createComputerPicker>[0];
const directory = "/workspace";
const sessionId = "ses_root";
const now = "2026-01-05T18:00:00.000Z";
const lastSeen = "2026-01-04T18:00:00.000Z";
const lastUsed = "2026-01-03T18:00:00.000Z";
const reason = "The owner hasn't shared this computer.";
const desktop = listedComputerSchema.parse({
  id: "travel", label: "Travel MacBook", kind: "member_machine", provider: "openwork_desktop", platform: "darwin",
  availability: "online", state: "online", lastSeenAt: lastSeen, ownerMemberId: null, access: null,
  reach: { outcome: "allow", route: "checked", scope: { surface: "sandbox", folders: [directory] } },
});
const vm = listedComputerSchema.parse({
  id: "build", label: "Build box", kind: "registered_vm", provider: "daytona", platform: "linux", availability: "paused",
  state: "starts_when_needed", lastSeenAt: null, ownerMemberId: null, access: null,
  reach: { outcome: "allow", route: "checked", scope: { surface: "whole_vm", folders: [directory] } },
});
const refused = listedComputerSchema.parse({
  ...vm, id: "scratch", label: "Scratch VM", provider: "freestyle", platform: undefined,
  reach: { outcome: "refuse", layer: "computer", code: "computer_not_allowed", message: reason, changeableBy: "computer_owner" },
});
const self = { ...desktop, id: "studio", label: "Studio Mac" };

function fixture(overrides: Partial<Dependencies> = {}, connected = true) {
  let selected: string | null = null;
  const binding = vi.fn<Dependencies["binding"]>(async () => selected === null ? null : { id: selected });
  const selectById = vi.fn<Dependencies["selectById"]>(async (_directory, _rootId, computerId) => {
    selected = computerId === THIS_COMPUTER_ID ? null : computerId;
    return { selected: true, message: "This chat now runs on Build box." };
  });
  const service = createComputerService(computersFixture(directory), {
    async status() { return "enabled"; },
    async listComputers() { return { status: "enabled", self, computers: [self, desktop, vm, refused] }; },
    async authorize() { throw new Error("The picker must not authorize work"); },
    sourceQueue: () => connected ? {
      async enqueue() { throw new Error("The picker must not enqueue work"); },
      async follow() { throw new Error("The picker must not follow work"); },
    } : null,
  });
  const picker = createComputerPicker({
    listComputers: service.listComputers,
    unavailable: service.unavailable,
    binding, selectById,
    async sandboxMode() { return "off"; },
    async sandboxRequired() { return false; },
    async localSandboxAvailable() { return true; },
    async interactions() { return { [THIS_COMPUTER_ID]: lastSeen, [LOCAL_SANDBOX_ID]: lastUsed, [desktop.id]: lastUsed }; },
    hostLabel: () => "Studio Mac",
    platform: () => "darwin",
    now: () => Date.parse(now),
    ...overrides,
  });
  return { picker, binding, selectById };
}

const hiddenState = (status: "off" | "unavailable") => ({ status, computers: [], selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null });

test.each(["off", "unavailable"] satisfies ("off" | "unavailable")[])("returns an empty state when Den is %s", async status => {
  const sandboxMode = vi.fn<Dependencies["sandboxMode"]>();
  const { picker, binding } = fixture({ listComputers: async () => ({ status }), sandboxMode });
  await expect(picker.state(directory, sessionId)).resolves.toEqual(hiddenState(status));
  expect(binding).not.toHaveBeenCalled();
  expect(sandboxMode).not.toHaveBeenCalled();
});

test("reports a failed list without throwing", async () => {
  const { picker } = fixture({ async listComputers() { throw new Error("Not connected"); } });
  await expect(picker.state(directory, sessionId)).resolves.toEqual(hiddenState("unavailable"));
});

test("returns this computer, the hosted local sandbox, and every other listed computer with its activity and reach", async () => {
  const { picker, binding } = fixture({ hostLabel: () => "Travel MacBook" });
  const state = sessionComputerStateSchema.parse(await picker.state(directory, null));
  expect(state).toMatchObject({ status: "enabled", selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null });
  expect(binding).not.toHaveBeenCalled();
  expect(state.computers).toEqual([
    { id: THIS_COMPUTER_ID, name: self.label, kind: "this_computer", provider: "openwork_desktop", host: null, platform: "darwin", online: true,
      lastActiveAt: now, lastInteractedAt: lastSeen, selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false },
    { id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox", provider: LOCAL_SANDBOX_PROVIDER, host: self.label, platform: "linux", online: true,
      lastActiveAt: now, lastInteractedAt: lastUsed, selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false },
    { id: desktop.id, name: desktop.label, kind: "desktop", provider: "openwork_desktop", host: null, platform: "darwin", online: true,
      lastActiveAt: lastSeen, lastInteractedAt: lastUsed, selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false },
    { id: vm.id, name: vm.label, kind: "cloud_sandbox", provider: "daytona", host: null, platform: "linux", online: false,
      lastActiveAt: null, lastInteractedAt: null, selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false },
    { id: refused.id, name: refused.label, kind: "cloud_sandbox", provider: "freestyle", host: null, platform: null, online: false,
      lastActiveAt: null, lastInteractedAt: null, selectable: false, unavailableReason: reason, unavailableCode: "computer_not_allowed", canAllowAccess: false },
  ]);
});

test.each([
  {
    name: "a desktop without a source queue",
    computer: desktop, connected: false, unavailableReason: computersConnecting, unavailableCode: "connecting",
  },
  {
    name: "a policy refusal",
    computer: listedComputerSchema.parse({
      ...desktop, reach: { outcome: "refuse", layer: "source", code: "source_not_allowed", message: reason, changeableBy: "computer_owner" },
    }),
    unavailableReason: reason, unavailableCode: "source_not_allowed",
  },
  {
    name: "an offline desktop",
    computer: listedComputerSchema.parse({ ...desktop, availability: "offline", state: "offline", lastSeenAt: null }),
    unavailableReason: `${desktop.label} is offline and has not been seen yet. Nothing ran there.`, unavailableCode: "offline",
  },
  {
    name: "a desktop without sandbox folders",
    computer: listedComputerSchema.parse({ ...desktop, reach: { outcome: "allow", route: "direct", scope: null } }),
    unavailableReason: `${desktop.label} can't take work from other computers yet.`, unavailableCode: "unsupported",
  },
  {
    name: "a VM with an unsupported provider",
    computer: listedComputerSchema.parse({ ...vm, provider: "other" }),
    unavailableReason: `${vm.label} can't take work from other computers yet.`, unavailableCode: "unsupported",
  },
  {
    name: "a VM without whole-computer access",
    computer: listedComputerSchema.parse({ ...vm, reach: { outcome: "allow", route: "direct", scope: null } }),
    unavailableReason: `I can't use ${vm.label} without its owner's approval to access the entire computer.`, unavailableCode: "computer_not_allowed",
  },
])("returns the selection refusal code and reason for $name", async ({ computer, connected, unavailableReason, unavailableCode }) => {
  const { picker } = fixture({ async listComputers() { return { status: "enabled", computers: [computer] }; } }, connected);
  const state = await picker.state(directory, null);
  expect(state.computers.find(row => row.id === computer.id)).toMatchObject({ selectable: false, unavailableReason, unavailableCode });
});

const ownerAccess = { choice: null, folders: [] };

test.each([
  { name: "an owned registered VM needing access", computer: { ...refused, access: ownerAccess }, code: "computer_not_allowed", canAllowAccess: true },
  { name: "the same VM without ownership", computer: refused, code: "computer_not_allowed", canAllowAccess: false },
  { name: "a desktop needing access", computer: { ...desktop, reach: refused.reach, access: ownerAccess }, code: "computer_not_allowed", canAllowAccess: false },
  { name: "a selectable owned VM", computer: { ...vm, access: ownerAccess }, code: null, canAllowAccess: false },
])("reports whether the owner can allow access for $name", async ({ computer, code, canAllowAccess }) => {
  const { picker } = fixture({ async listComputers() { return { status: "enabled", computers: [computer] }; } });
  const state = await picker.state(directory, null);
  expect(state.computers.find(row => row.id === computer.id)).toMatchObject({
    selectable: code === null, unavailableCode: code, canAllowAccess,
  });
});

test("omits an unavailable local sandbox and uses the hostname when Den has no self row", async () => {
  const { picker } = fixture({
    async localSandboxAvailable() { return false; },
    async listComputers() { return { status: "enabled", computers: [] }; },
  });
  expect((await picker.state(directory, null)).computers).toMatchObject([{ id: THIS_COMPUTER_ID, name: "Studio Mac" }]);
});

test("reflects the current selection and returns refreshed state after a new selection", async () => {
  const { picker, binding, selectById } = fixture();
  await expect(picker.state(directory, sessionId)).resolves.toMatchObject({ selectedId: THIS_COMPUTER_ID });
  await expect(picker.select(directory, sessionId, vm.id)).resolves.toMatchObject({ selected: true, selectedId: vm.id });
  expect(selectById).toHaveBeenCalledWith(directory, sessionId, vm.id);
  expect(binding).toHaveBeenCalledWith(directory, sessionId);
  await expect(picker.state(directory, sessionId)).resolves.toMatchObject({ selectedId: vm.id });
  await expect(picker.select(directory, sessionId, THIS_COMPUTER_ID)).resolves.toMatchObject({ selected: true, selectedId: THIS_COMPUTER_ID });
});

test.each([
  { mode: "tools", selectedId: THIS_COMPUTER_ID },
  { mode: "only", selectedId: LOCAL_SANDBOX_ID },
] as const)("sandbox mode $mode reports the active computer and refuses selection without changing the binding", async ({ mode, selectedId }) => {
  let sandboxMode: Awaited<ReturnType<Dependencies["sandboxMode"]>> = "off";
  const { picker, binding, selectById } = fixture({ sandboxMode: async () => sandboxMode });
  await expect(picker.select(directory, sessionId, vm.id)).resolves.toMatchObject({ selected: true, selectedId: vm.id });
  selectById.mockClear();
  binding.mockClear();
  sandboxMode = mode;

  const state = await picker.state(directory, sessionId);
  expect(state).toMatchObject({
    selectedId, sandboxMode: mode, lockedCode: "local_sandbox",
    lockedReason: "This chat can't run on another computer while OpenWork Sandbox is on. It can be turned off in Settings > Permissions, unless the organization requires it.",
  });
  expect(state.computers).toEqual((await fixture().picker.state(directory, null)).computers);
  await expect(picker.state(directory, null)).resolves.toMatchObject({ selectedId: null, sandboxMode: mode });
  await expect(picker.select(directory, sessionId, desktop.id)).resolves.toEqual({
    ...state, selected: false,
    message: "This chat can't run on another computer while OpenWork Sandbox is on. It can be turned off in Settings > Permissions, unless the organization requires it.",
  });
  expect(selectById).not.toHaveBeenCalled();
  expect(binding).not.toHaveBeenCalled();

  sandboxMode = "off";
  await expect(picker.state(directory, sessionId)).resolves.toMatchObject({ selectedId: vm.id, sandboxMode: null, lockedCode: null });
});

test("sandbox-only mode falls back to This computer when the Local sandbox row isn't listed", async () => {
  const { picker } = fixture({ sandboxMode: async () => "only", localSandboxAvailable: async () => false });
  const state = await picker.state(directory, sessionId);
  expect(state).toMatchObject({ selectedId: THIS_COMPUTER_ID, sandboxMode: "only", lockedCode: "local_sandbox" });
  expect(state.computers.some(row => row.id === LOCAL_SANDBOX_ID)).toBe(false);
});

test.each([
  { policy: "requires it", sandboxRequired: async () => true },
  { policy: "can't be checked", sandboxRequired: async () => { throw new Error("Policy could not be checked"); } },
])("refuses selection without changing the binding when policy $policy", async ({ sandboxRequired }) => {
  let sandboxMode: Awaited<ReturnType<Dependencies["sandboxMode"]>> = "off";
  const readRequired = vi.fn(sandboxRequired);
  const { picker, selectById } = fixture({ sandboxMode: async () => sandboxMode, sandboxRequired: readRequired });
  await expect(picker.select(directory, sessionId, vm.id)).resolves.toMatchObject({ selected: true, selectedId: vm.id });
  selectById.mockClear();
  sandboxMode = "tools";
  const message = "This chat can't run on another computer because your organization requires OpenWork Sandbox.";
  const expected = {
    selectedId: THIS_COMPUTER_ID, sandboxMode: "tools", lockedCode: "local_sandbox_required", lockedReason: message,
  };
  await expect(picker.state(directory, sessionId)).resolves.toMatchObject(expected);
  readRequired.mockClear();
  await expect(picker.select(directory, sessionId, desktop.id)).resolves.toMatchObject({ ...expected, selected: false, message });
  expect(readRequired).toHaveBeenCalledTimes(1);
  expect(selectById).not.toHaveBeenCalled();

  sandboxMode = "off";
  await expect(picker.state(directory, sessionId)).resolves.toMatchObject({ selectedId: vm.id });
});

test("returns the required refusal message even when the computer list is unavailable", async () => {
  const sandboxRequired = vi.fn(async () => true);
  const { picker, selectById } = fixture({
    sandboxMode: async () => "only", sandboxRequired, listComputers: async () => ({ status: "unavailable" }),
  });
  await expect(picker.select(directory, sessionId, vm.id)).resolves.toEqual({
    ...hiddenState("unavailable"), selected: false,
    message: "This chat can't run on another computer because your organization requires OpenWork Sandbox.",
  });
  expect(sandboxRequired).toHaveBeenCalledTimes(1);
  expect(selectById).not.toHaveBeenCalled();
});

const optionalSandboxAccess = {
  enabled: true, scope: "fixture", useRequired: false, hostDenied: false, hostPolicyVerified: true,
};

test.each([
  { name: "policy requires sandbox use", access: { ...optionalSandboxAccess, useRequired: true }, code: "local_sandbox_required" },
  { name: "policy denies host execution", access: { ...optionalSandboxAccess, hostDenied: true }, code: "local_sandbox_required" },
  { name: "host policy isn't verified", access: { ...optionalSandboxAccess, hostPolicyVerified: false }, code: "local_sandbox_required" },
  { name: "the policy lookup rejects", access: null, code: "local_sandbox_required" },
  { name: "policy makes the sandbox optional", access: optionalSandboxAccess, code: "local_sandbox" },
])("the default picker reports $code when $name", async ({ access, code }) => {
  const config = computersFixture(directory);
  const policy = managedDesktopPolicy(config);
  vi.spyOn(localSandboxRuntime(config), "status").mockResolvedValue({ mode: "tools" });
  vi.spyOn(policy.computersDen, "status").mockResolvedValue("enabled");
  vi.spyOn(policy.computersDen, "listComputers").mockResolvedValue({ status: "enabled", self, computers: [] });
  vi.spyOn(interactionsModule, "computerInteractions").mockReturnValue({ read: async () => ({}), touch: async () => {} });
  const readAccess = vi.spyOn(policy, "localSandboxAccess");
  if (access) readAccess.mockResolvedValue(access);
  else readAccess.mockRejectedValue(new Error("Policy could not be checked"));

  await expect(defaultComputerPicker(config).state(directory, sessionId)).resolves.toMatchObject({ lockedCode: code });
  expect(readAccess).toHaveBeenCalledTimes(1);
});

test("returns the service's selection error with fresh state", async () => {
  const { picker } = fixture({ async selectById() { throw new Error(reason); } });
  await expect(picker.select(directory, sessionId, refused.id)).resolves.toMatchObject({ selected: false, message: reason, selectedId: THIS_COMPUTER_ID });
});

test("the list follows the routing status and shares one request between simultaneous readers", async () => {
  let status: "off" | "unavailable" | "enabled" = "off";
  const listComputers = vi.fn(async () => ({ status: "enabled" as const, computers: [vm] }));
  const list = routedComputerList({ status: async () => ({ status }), listComputers });
  await expect(list()).resolves.toEqual({ status: "off" });
  expect(listComputers).not.toHaveBeenCalled();
  status = "enabled";
  await Promise.all([list(), list(), list()]);
  expect(listComputers).toHaveBeenCalledTimes(1);
  await list();
  expect(listComputers).toHaveBeenCalledTimes(2);
  status = "unavailable";
  await expect(list()).resolves.toEqual({ status: "unavailable" });
  expect(listComputers).toHaveBeenCalledTimes(2);
});
