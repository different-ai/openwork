import {
  LOCAL_SANDBOX_ID,
  LOCAL_SANDBOX_PROVIDER,
  THIS_COMPUTER_ID,
  sessionComputerStateSchema,
} from "@openwork/types/computer-picker";
import { listedComputerSchema } from "@openwork/types/den/computers";
import { expect, test, vi } from "vitest";
import { createComputerPicker, routedComputerList } from "../src/computers/picker.js";
import { computersSandboxConflict } from "../src/computers/tool-names.js";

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

function fixture(overrides: Partial<Dependencies> = {}) {
  let selected: string | null = null;
  const binding = vi.fn<Dependencies["binding"]>(async () => selected === null ? null : { id: selected });
  const selectById = vi.fn<Dependencies["selectById"]>(async (_directory, _rootId, computerId) => {
    selected = computerId === THIS_COMPUTER_ID ? null : computerId;
    return { selected: true, message: "This chat now runs on Build box." };
  });
  const picker = createComputerPicker({
    async listComputers() { return { status: "enabled", self, computers: [self, desktop, vm, refused] }; },
    unavailableReason: computer => computer.reach.outcome === "refuse" ? computer.reach.message : null,
    binding, selectById,
    async sandboxMode() { return "off"; },
    async localSandboxAvailable() { return true; },
    async interactions() { return { [THIS_COMPUTER_ID]: lastSeen, [LOCAL_SANDBOX_ID]: lastUsed, [desktop.id]: lastUsed }; },
    hostLabel: () => "Studio Mac",
    platform: () => "darwin",
    now: () => Date.parse(now),
    ...overrides,
  });
  return { picker, binding, selectById };
}

const hiddenState = (status: "off" | "unavailable") => ({ status, computers: [], selectedId: null, lockedReason: null });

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
  expect(state).toMatchObject({ status: "enabled", selectedId: null, lockedReason: null });
  expect(binding).not.toHaveBeenCalled();
  expect(state.computers).toEqual([
    { id: THIS_COMPUTER_ID, name: self.label, kind: "this_computer", provider: "openwork_desktop", host: null, platform: "darwin", online: true,
      lastActiveAt: now, lastInteractedAt: lastSeen, selectable: true, unavailableReason: null },
    { id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox", provider: LOCAL_SANDBOX_PROVIDER, host: self.label, platform: "linux", online: true,
      lastActiveAt: now, lastInteractedAt: lastUsed, selectable: true, unavailableReason: null },
    { id: desktop.id, name: desktop.label, kind: "desktop", provider: "openwork_desktop", host: null, platform: "darwin", online: true,
      lastActiveAt: lastSeen, lastInteractedAt: lastUsed, selectable: true, unavailableReason: null },
    { id: vm.id, name: vm.label, kind: "cloud_sandbox", provider: "daytona", host: null, platform: "linux", online: false,
      lastActiveAt: null, lastInteractedAt: null, selectable: true, unavailableReason: null },
    { id: refused.id, name: refused.label, kind: "cloud_sandbox", provider: "freestyle", host: null, platform: null, online: false,
      lastActiveAt: null, lastInteractedAt: null, selectable: false, unavailableReason: reason },
  ]);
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

test.each(["tools", "only"] satisfies ("tools" | "only")[])("sandbox mode %s locks selection without changing the computer rows", async mode => {
  const { picker, selectById } = fixture({ sandboxMode: async () => mode, binding: async () => ({ id: vm.id }) });
  const state = await picker.state(directory, sessionId);
  expect(state).toMatchObject({ selectedId: THIS_COMPUTER_ID, lockedReason: computersSandboxConflict });
  expect(state.computers).toEqual((await fixture().picker.state(directory, null)).computers);
  await expect(picker.select(directory, sessionId, vm.id)).resolves.toEqual({ ...state, selected: false, message: computersSandboxConflict });
  expect(selectById).not.toHaveBeenCalled();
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
