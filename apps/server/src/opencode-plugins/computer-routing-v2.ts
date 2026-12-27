import { computerSandboxScopeSchema } from "@openwork/types/den/computers";
import { LOCAL_SANDBOX_ID } from "@openwork/types/computer-picker";
import { z } from "zod";
import { computersSandboxConflict, localComputerTools, routedComputerTool } from "../computers/tool-names.js";
import { computerApprovalUnavailable, computerBindingChanged } from "../computers/messages.js";
import {
  isNativeChatBinding, nativeChatApprovalId, nativeChatGrantIdSchema, nativeChatPlatformSchema, nativeDeviceForBinding,
  nativeShellUnavailable, prepareNativeShell, type NativeRunInput,
} from "../computers/native-chat.js";
import { nativeChatSandboxConflict, nativeShellPermissionRequest, type ComputerPermissions } from "../computers/permissions.js";
import type { SandboxToolCall } from "../sandbox-tool-host.js";
import type { HostNativeTool, SandboxEngineResult, SandboxPluginContext, SandboxToolMode } from "./openwork-sandbox-v2.js";

const controlInput = z.strictObject({ computer: z.string().max(256).optional() });
export const computerStatusSchema = z.enum(["off", "enabled", "unavailable"]);
type ComputerStatus = z.infer<typeof computerStatusSchema>;
export const computerBindingSchema = z.object({
  id: z.string(), label: z.string(), folder: z.string(), shares: computerSandboxScopeSchema.optional(),
  revision: z.uuid().optional(), nativeGrantId: nativeChatGrantIdSchema.optional(), platform: nativeChatPlatformSchema.optional(),
});
type ComputerBinding = z.infer<typeof computerBindingSchema>;
type Location = { sessionId: string; directory?: string };
export type ComputerRouting = {
  status(): Promise<ComputerStatus>;
  binding(location: Location): Promise<ComputerBinding | null>;
  select(location: Location, input: z.infer<typeof controlInput>, signal: AbortSignal): Promise<string>;
  permissions(location: Location, name: string, input: unknown, signal: AbortSignal): Promise<ComputerPermissions | null>;
  execute(location: Location, approval: ComputerPermissions, name: string, input: unknown, signal: AbortSignal): Promise<SandboxEngineResult>;
};

const nativeShellOnly = "Use the shell tool for commands and file operations on the selected Native shell computer. Nothing ran.";
const nativeLocalTools = new Set(["read_audio", "read_video", "use_private_values"]);

export function nativeBlocksTool(id: string) {
  return (id !== "shell" && routedComputerTool(id) !== undefined)
    || localComputerTools.has(id) || nativeLocalTools.has(id)
    || id.startsWith("computer_")
    || (id.startsWith("sandbox_") && routedComputerTool(id.slice("sandbox_".length)) !== undefined);
}

export function computerInstruction(binding: ComputerBinding, mode: SandboxToolMode, status: ComputerStatus) {
  if (isNativeChatBinding(binding)) {
    const target = `This chat is set to Native shell on ${JSON.stringify(binding.label)}.`;
    if (mode !== "off") return `${target} ${nativeChatSandboxConflict}`;
    if (status !== "enabled") return `${target} ${nativeShellUnavailable} Do not use local tools in its place.`;
    const shell = binding.platform === "win32" ? "Windows cmd.exe" : binding.platform === "darwin" ? "macOS /bin/sh"
      : binding.platform === "linux" ? "Linux /bin/sh" : "the target's native shell";
    return `${target} Use the \`shell\` tool for commands and file operations, including reading, searching, and editing files on that computer. Each command starts a fresh ${shell} process, requires approval and runs in the foreground for at most 120 seconds. Set \`workdir\` to an absolute path on that computer when needed. Use \`runs_on\` with "this computer" when the person asks to switch back.`;
  }
  if (binding.shares) {
    const folders = binding.shares.folders.map(path => `${path} (${binding.shares?.writableFolders?.includes(path) ? "can edit" : "read-only"})`).join(", ");
    const network = binding.id === LOCAL_SANDBOX_ID ? "The guest has outbound internet access." : "The sandbox has no internet access.";
    return `This chat runs on ${binding.label}, inside its sandbox. Your file and shell tools work there in ${folders}. Other folders on that computer are not reachable. ${network} Use absolute paths on that computer.`;
  }
  return `This chat runs on ${binding.label}. Your file and shell tools work there, in ${binding.folder}. Use absolute paths on that computer; this machine's files are not there.`;
}

export function computerRouting(context: SandboxPluginContext, dependencies: ComputerRouting) {
  const root = async (sessionID: string): Promise<Location> => {
    const seen = new Set<string>();
    while (context.session.get && !seen.has(sessionID) && seen.size < 32) {
      seen.add(sessionID);
      const session = await context.session.get({ sessionID });
      if (!session) break;
      if (!session.parentID) return { sessionId: sessionID, directory: session.location?.directory };
      sessionID = session.parentID;
    }
    throw new Error("OpenWork couldn't check where this chat runs. Nothing ran on this computer.");
  };
  const bindingFor = async (sessionID: string) => dependencies.binding(await root(sessionID));
  const assertNotNative = async (sessionID: string, message = nativeShellOnly) => {
    if (isNativeChatBinding(await bindingFor(sessionID))) throw new Error(message);
  };
  const control = (mode: SandboxToolMode): HostNativeTool => ({
    name: "runs_on",
    description: "Use this when the person names one of their computers, such as ‘on my build box’. Normal file and shell tools work on that computer. Without a name, list their computers and where this chat runs now. Choose ‘this computer’ to switch back. Only the person can select Native shell in the computer picker; use shell for commands and file operations there.",
    input: z.toJSONSchema(controlInput), options: { codemode: false },
    async execute(value: unknown, call: SandboxToolCall) {
      call.signal.throwIfAborted();
      const text = mode !== "off" ? computersSandboxConflict : await dependencies.select(await root(call.sessionID), controlInput.parse(value), call.signal);
      return { content: [{ type: "text", text }] };
    },
  });
  const routes = (id: string) => routedComputerTool(id) !== undefined;
  const status = () => dependencies.status().catch((): ComputerStatus => "unavailable");
  const installPermissionHook = () => context.permission?.hook?.("evaluate", async event => {
    if (event.action === "shell" && event.metadata?.openworkConfirmRemoteCommand === true && event.effect === "allow") event.effect = "ask";
  });
  let permissionHook: ReturnType<typeof installPermissionHook>;
  let closed = false;
  return {
    control, routes, bindingFor, assertNotNative, status,
    async close() { closed = true; await (await permissionHook)?.dispose(); },
    async execute(id: string, value: unknown, call: SandboxToolCall, offeredStatus: ComputerStatus, readMode: () => Promise<SandboxToolMode>, catalogMode: SandboxToolMode = "off") {
      if (!routes(id) && !nativeBlocksTool(id)) return null;
      if (closed) throw new Error(computerApprovalUnavailable);
      call.signal.throwIfAborted();
      const location = await root(call.sessionID);
      const binding = await dependencies.binding(location);
      const assertNativeAvailable = async () => {
        if (catalogMode !== "off" || await readMode() !== "off") throw new Error(nativeChatSandboxConflict);
        if (offeredStatus !== "enabled" || await status() !== "enabled") throw new Error(nativeShellUnavailable);
      };
      let native: { input: NativeRunInput; approvalId: string; label: string } | undefined;
      if (binding && isNativeChatBinding(binding)) {
        if (id !== "shell") throw new Error(nativeShellOnly);
        if (!nativeDeviceForBinding(binding.id) || !binding.nativeGrantId || !binding.revision) throw new Error(nativeShellUnavailable);
        await assertNativeAvailable();
        const input = prepareNativeShell(false, id, value);
        native = { input, approvalId: nativeChatApprovalId(binding.revision, input), label: binding.label };
      } else if (catalogMode !== "off" || (!routes(id) && (offeredStatus === "off" || !localComputerTools.has(id)))) return null;
      if (offeredStatus === "off") {
        if (binding) throw new Error("Running work on other computers is turned off. Nothing ran.");
        return null;
      }
      call.signal.throwIfAborted();
      const approval = await dependencies.permissions(location, id, value, call.signal);
      if (!approval) {
        if (binding) throw new Error(computerBindingChanged);
        return null;
      }
      if (native) {
        const [request] = approval.requests;
        const expected = nativeShellPermissionRequest(native.input);
        if (approval.bindingId !== native.approvalId) throw new Error(computerBindingChanged);
        if (approval.native !== true || approval.label !== native.label || !approval.label.trim()
          || approval.requests.length !== 1 || request?.action !== expected.action || request.confirm !== true || request.save.length !== 0
          || request.resources.length !== expected.resources.length || request.resources.some((resource, index) => resource !== expected.resources[index])) {
          throw new Error(computerApprovalUnavailable);
        }
      } else if (approval.native) throw new Error(computerBindingChanged);
      const nativeInput = native?.input;
      const permission = context.permission;
      if (!permission?.assert || !call.messageID || !call.id) throw new Error(computerApprovalUnavailable);
      for (const { action, resources, save, confirm } of approval.requests) {
        if (closed) throw new Error(computerApprovalUnavailable);
        if (confirm && !await (permissionHook ??= installPermissionHook())) throw new Error(computerApprovalUnavailable);
        if (closed) throw new Error(computerApprovalUnavailable);
        call.signal.throwIfAborted();
        await permission.assert({
          sessionID: call.sessionID, agent: call.agent,
          source: { type: "tool", messageID: call.messageID, id: call.id },
          action, resources, save,
          metadata: {
            computer: approval.label, ...(confirm ? { openworkConfirmRemoteCommand: true } : {}),
            ...(nativeInput ? { command: nativeInput.command, ...(nativeInput.workdir !== undefined ? { cwd: nativeInput.workdir } : {}) } : {}),
          },
        });
      }
      call.signal.throwIfAborted();
      if (native) await assertNativeAvailable();
      const currentLocation = await root(call.sessionID);
      if (closed) throw new Error(computerApprovalUnavailable);
      call.signal.throwIfAborted();
      return dependencies.execute(currentLocation, approval, id, value, call.signal);
    },
  };
}
