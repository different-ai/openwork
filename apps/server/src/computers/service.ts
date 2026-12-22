import { computerActionForToolCall, formatLastSeen, matchComputers, offlineMessage } from "@openwork/computers";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID, type PickerUnavailableCode } from "@openwork/types/computer-picker";
import { COMPUTER_STATE_LABELS, computerSandboxScopeSchema, computerToolCallSchema, isExecutableVmProvider, type Computer, type ComputerToolCall, type ListedComputer } from "@openwork/types/den/computers";
import { ZodError } from "zod";
import type { SandboxToolName, SandboxToolResult } from "../sandbox-tool-host.js";
import type { ServerConfig } from "../types.js";
import { bindingApprovalId, computerBindings, type ComputerBinding } from "./bindings.js";
import { computersConnecting, computersUnavailable, type createComputersDen } from "./den.js";
import { computerExecutor } from "./executors/index.js";
import { translateComputerInput } from "./input.js";
import { sandboxWorkspace } from "../sandbox-paths.js";
import { COMPUTER_INTERACTION_THROTTLE_MS } from "./interactions.js";
import { computerBindingChanged, computerCannotTakeWork, computerUnreachable } from "./messages.js";
import { computerPermissionRequests } from "./permissions.js";
import { routedComputerTool } from "./tool-names.js";

const thisComputerSelected = "This chat now runs on this computer.";
const localSandboxLabel = "Local sandbox";
export const localSandboxUnavailable = "The local sandbox isn't available on this computer.";

type ComputerList = { status: "off" | "unavailable" } | { status: "enabled"; computers: ListedComputer[]; self?: Computer | null };
type ComputerDen = Pick<ReturnType<typeof createComputersDen>, "status" | "authorize"> & Partial<Pick<ReturnType<typeof createComputersDen>, "sourceQueue">> & {
  listComputers(): Promise<ComputerList>;
};
type LocalComputerOptions = {
  sandbox?: { execute(directory: string, call: ComputerToolCall, options: { sessionID: string; signal: AbortSignal }): Promise<SandboxToolResult> };
  interactions?: { touch(computerId: string): Promise<void> };
};
type ListedSelection = { binding: ComputerBinding; message: string; code: null } | { binding: null; message: string; code: PickerUnavailableCode };
type SelectionResult = { selected: boolean; message: string };

function prepare(tool: SandboxToolName, input: unknown, folder: string, phase: "approve" | "execute") {
  try {
    const translated = translateComputerInput(tool, input, folder, phase);
    return computerToolCallSchema.parse({ tool, input: translated });
  } catch (error) {
    if (error instanceof ZodError) throw new Error("That request can't run on the other computer. Check the command, path, or search pattern. Nothing ran.");
    throw error;
  }
}

function describe(computer: ListedComputer) {
  const lastSeen = computer.state === "offline" ? (computer.lastSeenAt ? `, last seen ${formatLastSeen(computer.lastSeenAt, Date.now())}` : ", not seen yet") : "";
  return `${computer.label} (${COMPUTER_STATE_LABELS[computer.state]}${lastSeen})`;
}

export function createComputerService(config: ServerConfig, den: ComputerDen, executor = computerExecutor, local?: LocalComputerOptions) {
  const bindings = computerBindings(config);
  const latestTouch = new Map<string, number>();
  async function touch(id: string): Promise<void> {
    if (!local?.interactions) return;
    const now = Date.now();
    const previous = latestTouch.get(id);
    if (previous !== undefined && now - previous < COMPUTER_INTERACTION_THROTTLE_MS) return;
    latestTouch.set(id, now);
    try { await local.interactions.touch(id); } catch {}
  }

  const names = (computers: ListedComputer[]) => computers.length ? computers.map(describe).join(", ") : "No other computers are available.";
  function listedSelection(computer: ListedComputer): ListedSelection {
    const { id, label, kind, provider, reach } = computer;
    if (kind === "member_machine" && !den.sourceQueue?.()) return { binding: null, message: computersConnecting, code: "connecting" };
    if (reach.outcome === "refuse") return { binding: null, message: reach.message, code: reach.code };
    if (kind === "member_machine") {
      if (computer.availability !== "online") return { binding: null, message: offlineMessage(label, computer.lastSeenAt, Date.now()), code: "offline" };
      const shares = reach.scope;
      const folder = shares?.folders[0];
      if (provider !== "openwork_desktop" || shares?.surface !== "sandbox" || !folder) return { binding: null, message: computerCannotTakeWork(label), code: "unsupported" };
      return {
        binding: { id, label, folder, kind, provider, shares },
        message: `This chat now runs on ${describe(computer)}. Shared folders: ${shares.folders.map(path => `${path} (${shares.writableFolders?.includes(path) ? "can edit" : "read-only"})`).join(", ")}.`,
        code: null,
      };
    }
    if (kind !== "registered_vm" || !isExecutableVmProvider(provider)) return { binding: null, message: computerCannotTakeWork(label), code: "unsupported" };
    const folder = reach.scope?.surface === "whole_vm" ? reach.scope.folders[0] : undefined;
    if (!folder) return { binding: null, message: `I can't use ${label} without its owner's approval to access the entire computer.`, code: "computer_not_allowed" };
    return { binding: { id, label, folder, kind, provider }, message: `This chat now runs on ${describe(computer)}. Work starts in ${folder} there.`, code: null };
  }

  async function enabledList() {
    const listed = await den.listComputers();
    if (listed.status !== "enabled") throw new Error(computersUnavailable);
    return listed;
  }

  async function bind(directory: string, rootId: string, binding: ComputerBinding | null, message: string): Promise<SelectionResult> {
    await bindings.set(directory, rootId, binding);
    if (binding) await touch(binding.id);
    return { selected: true, message };
  }

  async function bindListed(directory: string, rootId: string, computer: ListedComputer): Promise<SelectionResult> {
    const { binding, message } = listedSelection(computer);
    return binding ? bind(directory, rootId, binding, message) : { selected: false, message };
  }

  return {
    async status() { return { status: await den.status() }; },
    binding: bindings.get,
    listComputers: (): Promise<ComputerList> => den.listComputers(),
    unavailable(computer: ListedComputer): { reason: string; code: PickerUnavailableCode } | null {
      const { message, code } = listedSelection(computer);
      return code === null ? null : { reason: message, code };
    },
    async select(directory: string, rootId: string, requested?: string) {
      const { computers, self } = await enabledList();
      const query = requested?.trim();
      if (!query) {
        const binding = await bindings.get(directory, rootId);
        return `This chat runs on ${binding?.label ?? "this computer"}. ${names(computers)}`;
      }
      const matches = matchComputers(query, computers);
      if (query.toLowerCase() === "this computer" || (matches.length === 1 && matches[0]?.kind === "member_machine" && matches[0].availability === "online" && matches[0].label.toLowerCase() === "this computer")) {
        return (await bind(directory, rootId, null, thisComputerSelected)).message;
      }
      if (matches.length > 1) return `More than one computer matches: ${names(matches)}. Ask which one to use.`;
      const [computer] = matches;
      if (!computer) return `I couldn't find a computer called ${query}. ${names(computers)}`;
      if (self?.id === computer.id) return (await bind(directory, rootId, null, thisComputerSelected)).message;
      return (await bindListed(directory, rootId, computer)).message;
    },
    async selectById(directory: string, rootId: string, computerId: string): Promise<SelectionResult> {
      const { computers, self } = await enabledList();
      if (computerId === THIS_COMPUTER_ID || computerId === self?.id) {
        const cleared = await bind(directory, rootId, null, thisComputerSelected);
        await touch(THIS_COMPUTER_ID);
        return cleared;
      }
      if (computerId === LOCAL_SANDBOX_ID) {
        if (!local?.sandbox) return { selected: false, message: localSandboxUnavailable };
        const folder = sandboxWorkspace(directory);
        const shares = computerSandboxScopeSchema.safeParse({ surface: "sandbox", folders: [folder], writableFolders: config.readOnly ? [] : [folder] });
        if (!shares.success) return { selected: false, message: "The local sandbox can't open this project folder." };
        return bind(directory, rootId, { id: LOCAL_SANDBOX_ID, label: localSandboxLabel, folder, provider: LOCAL_SANDBOX_PROVIDER, shares: shares.data }, `This chat now runs on ${localSandboxLabel}.`);
      }
      const computer = computers.find(computer => computer.id === computerId);
      return computer ? bindListed(directory, rootId, computer) : { selected: false, message: "That computer is no longer available to you." };
    },
    permissions(binding: ComputerBinding, name: string, input: unknown) {
      const tool = routedComputerTool(name);
      if (!tool) throw new Error(`This chat runs on ${binding.label}. That tool only works on this computer.`);
      const call = prepare(tool, input, binding.folder, "approve");
      const requests = computerPermissionRequests(tool, call.input);
      return { bindingId: bindingApprovalId(binding), label: binding.label, requests };
    },
    async execute(directory: string, rootId: string, bindingId: string, name: string, input: unknown, signal: AbortSignal) {
      const getApprovedBinding = async () => {
        const binding = await bindings.get(directory, rootId);
        if (!binding || bindingApprovalId(binding) !== bindingId) throw new Error(computerBindingChanged);
        return binding;
      };
      const binding = await getApprovedBinding();
      const tool = routedComputerTool(name);
      if (!tool) throw new Error(`This chat runs on ${binding.label}. That tool only works on this computer.`);
      const call = prepare(tool, input, binding.folder, "execute");
      let result: SandboxToolResult;
      if (binding.provider === LOCAL_SANDBOX_PROVIDER) {
        if (!local?.sandbox) throw new Error(localSandboxUnavailable);
        await getApprovedBinding();
        result = await local.sandbox.execute(directory, call, { sessionID: rootId, signal });
      } else if (binding.kind === "member_machine") {
        await getApprovedBinding();
        result = await executor(binding.provider ?? "openwork_desktop").run({ id: binding.id, label: binding.label, call, signal }, { queue: den.sourceQueue?.() });
      } else {
        if (binding.provider && !isExecutableVmProvider(binding.provider)) throw new Error(computerCannotTakeWork(binding.label));
        const { decision, connection, computer } = await den.authorize(binding.id, computerActionForToolCall(call), signal);
        if (decision.outcome === "refuse") throw new Error(decision.message);
        if (!connection || computer.kind !== "registered_vm" || computer.id !== binding.id) throw new Error(computerUnreachable(binding.label));
        await getApprovedBinding();
        if (binding.provider && connection.provider !== binding.provider) throw new Error(computerBindingChanged);
        if (!isExecutableVmProvider(connection.provider)) throw new Error(computerCannotTakeWork(computer.label));
        result = await executor(connection.provider).run({ id: binding.id, label: computer.label, connection, scope: decision.scope, call, signal }, {});
      }
      await touch(binding.id);
      return result;
    },
  };
}
