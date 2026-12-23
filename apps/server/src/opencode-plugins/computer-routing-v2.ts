import { computerSandboxScopeSchema } from "@openwork/types/den/computers";
import { LOCAL_SANDBOX_ID } from "@openwork/types/computer-picker";
import { z } from "zod";
import { computersSandboxConflict, localComputerTools, routedComputerTool } from "../computers/tool-names.js";
import { computerApprovalUnavailable } from "../computers/messages.js";
import type { ComputerPermissions } from "../computers/permissions.js";
import type { SandboxToolCall } from "../sandbox-tool-host.js";
import type { HostNativeTool, SandboxEngineResult, SandboxPluginContext, SandboxToolMode } from "./openwork-sandbox-v2.js";

const controlInput = z.strictObject({ computer: z.string().max(256).optional() });
export const computerStatusSchema = z.enum(["off", "enabled", "unavailable"]);
type ComputerStatus = z.infer<typeof computerStatusSchema>;
export const computerBindingSchema = z.object({ id: z.string(), label: z.string(), folder: z.string(), shares: computerSandboxScopeSchema.optional() });
type Location = { sessionId: string; directory?: string };
export type ComputerRouting = {
  status(): Promise<ComputerStatus>;
  binding(location: Location): Promise<z.infer<typeof computerBindingSchema> | null>;
  select(location: Location, input: z.infer<typeof controlInput>, signal: AbortSignal): Promise<string>;
  permissions(location: Location, name: string, input: unknown, signal: AbortSignal): Promise<ComputerPermissions | null>;
  execute(location: Location, approval: ComputerPermissions, name: string, input: unknown, signal: AbortSignal): Promise<SandboxEngineResult>;
};

export function computerRouting(context: SandboxPluginContext, dependencies: ComputerRouting) {
  const root = async (sessionID: string): Promise<Location> => {
    const seen = new Set<string>();
    while (!seen.has(sessionID) && seen.size < 32) {
      seen.add(sessionID);
      if (!context.session.get) return { sessionId: sessionID };
      const session = await context.session.get({ sessionID });
      if (!session) break;
      if (!session.parentID) return { sessionId: sessionID, directory: session.location?.directory };
      sessionID = session.parentID;
    }
    throw new Error("OpenWork couldn't check where this chat runs. Nothing ran on this computer.");
  };
  const control = (mode: SandboxToolMode): HostNativeTool => ({
    name: "runs_on",
    description: "Use this when the person names one of their computers, such as ‘on my build box’. After choosing it, normal file and shell tools work there. Without a name, list their computers and where this chat runs now. Choose ‘this computer’ to switch back.",
    input: z.toJSONSchema(controlInput), options: { codemode: false },
    async execute(value: unknown, call: SandboxToolCall) {
      const text = mode !== "off" ? computersSandboxConflict : await dependencies.select(await root(call.sessionID), controlInput.parse(value), call.signal);
      return { content: [{ type: "text", text }] };
    },
  });
  const routes = (id: string) => routedComputerTool(id) !== undefined;
  const installPermissionHook = () => context.permission?.hook?.("evaluate", async event => {
    if (event.action === "shell" && event.metadata?.openworkConfirmRemoteCommand === true && event.effect === "allow") event.effect = "ask";
  });
  let permissionHook: ReturnType<typeof installPermissionHook>;
  return {
    control, routes,
    async close() { await (await permissionHook)?.dispose(); },
    status: () => dependencies.status().catch((): ComputerStatus => "unavailable"),
    async execute(id: string, value: unknown, call: SandboxToolCall, status: ComputerStatus) {
      if (!routes(id) && (status === "off" || !localComputerTools.has(id))) return null;
      const location = await root(call.sessionID);
      if (status === "off") {
        if (await dependencies.binding(location)) throw new Error("Running work on other computers is turned off. Nothing ran.");
        return null;
      }
      const approval = await dependencies.permissions(location, id, value, call.signal);
      if (!approval) return null;
      const permission = context.permission;
      if (!permission?.assert || !call.messageID || !call.id) throw new Error(computerApprovalUnavailable);
      for (const { action, resources, save, confirm } of approval.requests) {
        if (confirm && !await (permissionHook ??= installPermissionHook())) throw new Error(computerApprovalUnavailable);
        call.signal.throwIfAborted();
        await permission.assert({
          sessionID: call.sessionID, agent: call.agent,
          source: { type: "tool", messageID: call.messageID, id: call.id },
          action, resources, save, metadata: { computer: approval.label, ...(confirm ? { openworkConfirmRemoteCommand: true } : {}) },
        });
      }
      call.signal.throwIfAborted();
      const currentLocation = await root(call.sessionID);
      call.signal.throwIfAborted();
      return dependencies.execute(currentLocation, approval, id, value, call.signal);
    },
    async instruction(sessionID: string) {
      const binding = await dependencies.binding(await root(sessionID));
      if (binding?.shares) {
        const folders = binding.shares.folders.map(path => `${path} (${binding.shares?.writableFolders?.includes(path) ? "can edit" : "read-only"})`).join(", ");
        const network = binding.id === LOCAL_SANDBOX_ID ? "The guest has outbound internet access." : "The sandbox has no internet access.";
        return `This chat runs on ${binding.label}, inside its sandbox. Your file and shell tools work there in ${folders}. Other folders on that computer are not reachable. ${network} Use absolute paths on that computer.`;
      }
      return binding ? `This chat runs on ${binding.label}. Your file and shell tools work there, in ${binding.folder}. Use absolute paths on that computer; this machine's files are not there.` : null;
    },
  };
}
