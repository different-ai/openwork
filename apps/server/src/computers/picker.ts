import { hostname } from "node:os";
import { resolve } from "node:path";
import {
  LOCAL_SANDBOX_ID,
  LOCAL_SANDBOX_PROVIDER,
  THIS_COMPUTER_ID,
  type PickerComputer,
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
import { createComputerService, localSandboxUnavailable } from "./service.js";
import { computersSandboxConflict, computersSandboxRequired } from "./tool-names.js";

type SandboxMode = "off" | PickerSandboxMode;
type ComputerList = { status: "off" | "unavailable" } | { status: "enabled"; computers: ListedComputer[]; self?: Computer | null };
type SelectionResult = Pick<SessionComputerSelectResponse, "selected" | "message">;

type PickerDeps = {
  listComputers(): Promise<ComputerList>;
  unavailable(computer: ListedComputer): { reason: string; code: PickerUnavailableCode } | null;
  binding(directory: string, rootId: string): Promise<{ id: string } | null>;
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
  async function sandboxLock() {
    let required: boolean;
    try { required = await deps.sandboxRequired(); }
    catch { required = true; }
    return required
      ? { lockedReason: computersSandboxRequired, lockedCode: "local_sandbox_required" } as const
      : { lockedReason: computersSandboxConflict, lockedCode: "local_sandbox" } as const;
  }

  async function state(directory: string, rootId: string | null, knownMode?: SandboxMode): Promise<SessionComputerState> {
    let listed: ComputerList;
    try { listed = await deps.listComputers(); }
    catch { listed = { status: "unavailable" }; }
    if (listed.status !== "enabled") return { status: listed.status, computers: [], selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null };

    const [mode, localAvailable, interactions] = await Promise.all([
      knownMode ?? deps.sandboxMode(directory),
      deps.localSandboxAvailable(directory),
      deps.interactions(),
    ]);
    const interactedAt = (id: string) => Object.hasOwn(interactions, id) ? interactions[id] : null;
    const now = new Date(deps.now()).toISOString();
    const host = listed.self?.label ?? deps.hostLabel();
    const computers: PickerComputer[] = [{
      id: THIS_COMPUTER_ID, name: host, kind: "this_computer", provider: "openwork_desktop", host: null,
      platform: deps.platform(), online: true, lastActiveAt: now, lastInteractedAt: interactedAt(THIS_COMPUTER_ID),
      selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false,
    }];
    if (localAvailable) computers.push({
      id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox", provider: LOCAL_SANDBOX_PROVIDER, host,
      platform: "linux", online: true, lastActiveAt: now, lastInteractedAt: interactedAt(LOCAL_SANDBOX_ID),
      selectable: true, unavailableReason: null, unavailableCode: null, canAllowAccess: false,
    });
    for (const computer of listed.computers) {
      if (computer.id === listed.self?.id) continue;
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
    const binding = !locked && rootId !== null ? await deps.binding(directory, rootId) : null;
    const activeId = mode === "only" && localAvailable ? LOCAL_SANDBOX_ID : binding?.id ?? THIS_COMPUTER_ID;
    return {
      status: listed.status, computers,
      selectedId: rootId === null ? null : activeId,
      ...lock,
      sandboxMode: locked ? mode : null,
    };
  }

  return {
    state: (directory: string, rootId: string | null) => state(directory, rootId),
    async select(directory: string, rootId: string, computerId: string): Promise<SessionComputerSelectResponse> {
      const mode = await deps.sandboxMode(directory);
      if (mode !== "off") {
        const current = await state(directory, rootId, mode);
        const message = current.lockedReason ?? (await sandboxLock()).lockedReason;
        return { ...current, selected: false, message };
      }
      let result: SelectionResult;
      try { result = await deps.selectById(directory, rootId, computerId); }
      catch (error) { result = { selected: false, message: error instanceof Error ? error.message : computersUnavailable }; }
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
