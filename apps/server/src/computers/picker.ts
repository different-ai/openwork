import { hostname } from "node:os";
import { resolve } from "node:path";
import {
  LOCAL_SANDBOX_ID,
  LOCAL_SANDBOX_PROVIDER,
  THIS_COMPUTER_ID,
  type PickerComputer,
  type NativeAccess,
  type PickerSandboxMode,
  type PickerUnavailableCode,
  type SessionComputerSelectResponse,
  type SessionComputerState,
} from "@openwork/types/computer-picker";
import type { Computer, ListedComputer } from "@openwork/types/den/computers";
import { localSandboxRuntime } from "../local-sandbox-runtime.js";
import { managedDesktopPolicy } from "../managed-desktop-policy.js";
import { checkSandboxPlatform } from "../sandbox-preparation.js";
import type { ServerConfig } from "../types.js";
import { computersUnavailable } from "./den.js";
import { computerInteractions } from "./interactions.js";
import { nativeAccess } from "./native-access.js";
import { nativeDeviceForBinding, nativeShellLabel, nativeTargetPrefix, type NativeTarget } from "./native-chat.js";
import { createComputerService, localSandboxUnavailable } from "./service.js";
import { computersSandboxConflict, computersSandboxRequired } from "./tool-names.js";

type SandboxMode = "off" | PickerSandboxMode;
type ComputerList = { status: "off" | "unavailable" } | { status: "enabled"; computers: ListedComputer[]; self?: Computer | null };
type SelectionResult = Pick<SessionComputerSelectResponse, "selected" | "message">;
type PickerBinding = { id: string; label?: string; nativeGrantId?: string; platform?: PickerComputer["platform"] };
const nativeUnavailable = "That computer's native shell is no longer available to you.";
const nativeGrantChanged = "Native shell access changed. Select this computer again to use the new grant.";

type PickerDeps = {
  listComputers(): Promise<ComputerList>;
  nativeTargets?(): Promise<NativeTarget[]>;
  unavailable(computer: ListedComputer): { reason: string; code: PickerUnavailableCode } | null;
  binding(directory: string, rootId: string): Promise<PickerBinding | null>;
  selectById(directory: string, rootId: string, computerId: string): Promise<SelectionResult>;
  sandboxMode(directory: string): Promise<SandboxMode>;
  sandboxRequired(): Promise<boolean>;
  localSandboxAvailable(directory: string): Promise<boolean>;
  interactions(): Promise<Record<string, string>>;
  hostLabel(): string;
  platform(): PickerComputer["platform"];
  now(): number;
};

function pickerPlatform(platform: unknown): PickerComputer["platform"] {
  return platform === "darwin" || platform === "win32" || platform === "linux" ? platform : null;
}

export function createComputerPicker(deps: PickerDeps) {
  async function sandboxRequired() {
    try { return await deps.sandboxRequired(); }
    catch { return true; }
  }

  async function sandboxLock() {
    return await sandboxRequired()
      ? { lockedReason: computersSandboxRequired, lockedCode: "local_sandbox_required" } as const
      : { lockedReason: computersSandboxConflict, lockedCode: "local_sandbox" } as const;
  }

  async function state(directory: string, rootId: string | null, knownMode?: SandboxMode): Promise<SessionComputerState> {
    let listed: ComputerList;
    try { listed = await deps.listComputers(); }
    catch { listed = { status: "unavailable" }; }
    let boundNative: PickerBinding | null = null;
    if (listed.status !== "enabled" && deps.nativeTargets && rootId !== null) {
      const current = await deps.binding(directory, rootId);
      if (current?.id.startsWith(nativeTargetPrefix)) boundNative = current;
    }
    if (listed.status !== "enabled" && !boundNative) {
      return { status: listed.status, computers: [], selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null };
    }

    const [mode, localAvailable, interactions] = await Promise.all([
      knownMode ?? deps.sandboxMode(directory),
      deps.localSandboxAvailable(directory),
      deps.interactions(),
    ]);
    const available = listed.status === "enabled";
    const self = listed.status === "enabled" ? listed.self : null;
    const routed = listed.status === "enabled" ? listed.computers : [];
    const interactedAt = (id: string) => Object.hasOwn(interactions, id) ? interactions[id] : null;
    const now = new Date(deps.now()).toISOString();
    const host = self?.label ?? deps.hostLabel();
    const computers: PickerComputer[] = [{
      id: THIS_COMPUTER_ID, name: host, kind: "this_computer", provider: "openwork_desktop", host: null,
      platform: deps.platform(), online: true, lastActiveAt: now, lastInteractedAt: interactedAt(THIS_COMPUTER_ID),
      selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false,
    }];
    if (localAvailable && (available || mode === "only")) computers.push({
      id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox", provider: LOCAL_SANDBOX_PROVIDER, host,
      platform: "linux", online: true, lastActiveAt: now, lastInteractedAt: interactedAt(LOCAL_SANDBOX_ID),
      selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false,
    });
    for (const computer of routed) {
      if (computer.id === self?.id || computer.id.startsWith(nativeTargetPrefix)) continue;
      const unavailable = deps.unavailable(computer);
      computers.push({
        id: computer.id, name: computer.label, kind: computer.kind === "member_machine" ? "desktop" : "cloud_sandbox",
        provider: computer.provider, host: null, platform: computer.platform ?? null,
        online: computer.availability === "online", lastActiveAt: computer.lastSeenAt, lastInteractedAt: interactedAt(computer.id),
        selectable: unavailable === null, unavailableReason: unavailable?.reason ?? null, unavailableCode: unavailable?.code ?? null,
        canAllowAccess: computer.kind === "registered_vm" && unavailable?.code === "computer_not_allowed"
          && computer.access !== null && computer.access !== undefined,
      });
    }
    const locked = mode !== "off";
    const lock = locked ? await sandboxLock() : { lockedReason: null, lockedCode: null };
    const binding = !locked && rootId !== null ? boundNative ?? await deps.binding(directory, rootId) : null;
    const activeId = mode === "only" && localAvailable ? LOCAL_SANDBOX_ID : binding?.id ?? THIS_COMPUTER_ID;
    if (!locked) {
      let targets: NativeTarget[] = [];
      if (available) {
        try { targets = await deps.nativeTargets?.() ?? []; } catch {}
      }
      const seen = new Set<string>();
      const required = targets.length > 0 && await sandboxRequired();
      for (const { id, label, platform, grantId } of targets) {
        const pickerId = `${nativeTargetPrefix}${id}`;
        if (id === self?.id || seen.has(pickerId) || !nativeDeviceForBinding(pickerId)) continue;
        seen.add(pickerId);
        const computer = routed.find(computer => computer.id === id);
        const grantChanged = binding?.id === pickerId && (binding.nativeGrantId !== grantId || binding.label !== nativeShellLabel(label));
        computers.push({
          id: pickerId, name: nativeShellLabel(label), kind: "desktop", native: true, provider: "openwork_desktop", host: null,
          platform: pickerPlatform(platform), online: true, lastActiveAt: computer?.lastSeenAt ?? now, lastInteractedAt: interactedAt(pickerId),
          selectable: !required, unavailableReason: required ? computersSandboxRequired : grantChanged ? nativeGrantChanged : null,
          ...(rootId && !required ? nativeAccess(directory, rootId, pickerId, grantId).describe() : {}),
          unavailableCode: null, canAllowAccess: false,
          ...(!required && grantChanged ? { requiresReselection: true } : {}),
        });
      }
      if (activeId.startsWith(nativeTargetPrefix) && !seen.has(activeId)) {
        const deviceId = nativeDeviceForBinding(activeId);
        const computer = routed.find(computer => computer.id === deviceId);
        const label = binding?.label ?? computer?.label;
        computers.push({
          id: activeId, name: label ? nativeShellLabel(label) : "Native shell",
          kind: "desktop", native: true, provider: "openwork_desktop", host: null,
          platform: binding?.platform ?? computer?.platform ?? null, online: false,
          lastActiveAt: computer?.lastSeenAt ?? null, lastInteractedAt: interactedAt(activeId),
          selectable: false, unavailableReason: nativeUnavailable, unavailableCode: "offline", canAllowAccess: false,
        });
      }
    }
    return {
      status: "enabled", computers,
      selectedId: rootId === null ? null : activeId,
      ...lock,
      sandboxMode: locked ? mode : null,
    };
  }

  return {
    state: (directory: string, rootId: string | null) => state(directory, rootId),
    async select(directory: string, rootId: string, computerId: string, access?: NativeAccess): Promise<SessionComputerSelectResponse> {
      if (access) {
        const id = nativeDeviceForBinding(computerId);
        const target = id && (await deps.nativeTargets?.())?.find(t => t.id === id);
        const allowed = target && (access.mode === "ask" || (await deps.sandboxMode(directory) === "off" && !await sandboxRequired()));
        const selected = !!(allowed && target && nativeAccess(directory, rootId, computerId, target.grantId).set(access));
        return { ...await state(directory, rootId), selected, message: selected ? "Updated command approvals." : nativeGrantChanged };
      }
      const mode = await deps.sandboxMode(directory);
      if (mode !== "off") {
        const current = await state(directory, rootId, mode);
        const message = current.lockedReason ?? (await sandboxLock()).lockedReason;
        return { ...current, selected: false, message };
      }
      const native = computerId.startsWith(nativeTargetPrefix);
      if (native) {
        const current = await state(directory, rootId, mode);
        const row = current.computers.find(row => row.id === computerId && row.native);
        if (!row?.selectable) return { ...current, selected: false, message: row?.unavailableReason ?? nativeUnavailable };
      }
      let result: SelectionResult;
      try { result = await deps.selectById(directory, rootId, computerId); }
      catch (error) { result = { selected: false, message: !native && error instanceof Error ? error.message : computersUnavailable }; }
      return { ...await state(directory, rootId), ...result };
    },
  };
}

export function routedComputerList(source: { status(): Promise<{ status: ComputerList["status"] }>; listComputers(): Promise<ComputerList> }) {
  let inFlight: Promise<ComputerList> | undefined;
  return async (): Promise<ComputerList> => {
    const { status } = await source.status();
    if (status !== "enabled") return { status };
    if (inFlight) return inFlight;
    const list = source.listComputers();
    inFlight = list;
    const settle = () => { if (inFlight === list) inFlight = undefined; };
    list.then(settle, settle);
    return list;
  };
}

export function defaultComputerPicker(config: ServerConfig) {
  const runtime = localSandboxRuntime(config);
  const policy = managedDesktopPolicy(config);
  const interactions = computerInteractions(config);
  const hostLabel = () => hostname().replace(/\.local$/i, "");
  const service = createComputerService(config, policy.computersDen, undefined, {
    sandbox: { execute: runtime.executeComputerCall },
    interactions,
  });
  async function localSandboxAvailable(directory: string) {
    if (!config.workspaces.some(workspace => resolve(workspace.path) === resolve(directory))) return false;
    try {
      if (!(await policy.localSandboxAccess()).enabled) return false;
      await checkSandboxPlatform("local");
      return true;
    } catch { return false; }
  }
  return createComputerPicker({
    listComputers: routedComputerList(service),
    nativeTargets: service.nativeTargets,
    unavailable: service.unavailable,
    binding: service.binding,
    async selectById(directory, rootId, computerId) {
      if (computerId === LOCAL_SANDBOX_ID && !await localSandboxAvailable(directory)) {
        return { selected: false, message: localSandboxUnavailable };
      }
      return service.selectById(directory, rootId, computerId);
    },
    sandboxMode: async directory => (await runtime.status(directory)).mode,
    async sandboxRequired() {
      const { useRequired, hostDenied, hostPolicyVerified } = await policy.localSandboxAccess();
      return useRequired || hostDenied || hostPolicyVerified === false;
    },
    localSandboxAvailable,
    interactions: interactions.read,
    hostLabel,
    platform: () => pickerPlatform(process.platform),
    now: Date.now,
  });
}
