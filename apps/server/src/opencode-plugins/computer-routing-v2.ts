import { computerSandboxScopeSchema } from "@openwork/types/den/computers";
import { LOCAL_SANDBOX_ID } from "@openwork/types/computer-picker";
import { z } from "zod";
import { computersSandboxConflict, localComputerTools, routedComputerTool } from "../computers/tool-names.js";
import { computerApprovalUnavailable, computerBindingChanged } from "../computers/messages.js";
import {
  isNativeChatBinding, nativeChatApprovalId, nativeChatGrantIdSchema, nativeChatPlatformSchema, nativeDeviceForBinding,
  computerChangeSchema, computerJobSchema, computerRunQuery, nativeShellUnavailable, prepareNativeShell, type NativeRunInput,
} from "../computers/native-chat.js";
import { nativeChatSandboxConflict, nativeShellPermissionRequest, type ComputerPermissions } from "../computers/permissions.js";
import type { SandboxToolCall } from "../sandbox-tool-host.js";
import type { HostNativeTool, SandboxEngineResult, SandboxPluginContext, SandboxToolMode } from "./openwork-sandbox-v2.js";

const controlInput = z.strictObject({
  computer: z.string().max(256).optional().describe("Change the default only when explicitly asked to switch."),
  routes: z.boolean().optional().describe("List target IDs, execution modes, access and setup issues without switching."),
  jobs: z.array(computerJobSchema).min(1).optional().describe("Independent commands in parallel, leaving the default untouched."),
  follow: computerRunQuery.optional().describe("Check or stop a background run by ID in this chat. Use offset to page through longer results."),
  change: computerChangeSchema.optional().describe("Request confirmation to switch the chat to a native: ID, or rename an owned desktop in OpenWork with its rdv_ ID and renameTo. Never change OS hostnames."),
});
export const computerStatusSchema = z.enum(["off", "enabled", "unavailable"]);
type ComputerStatus = z.infer<typeof computerStatusSchema>;
export const computerBindingSchema = z.object({
  id: z.string(), label: z.string(), folder: z.string(), shares: computerSandboxScopeSchema.optional(),
  revision: z.uuid().optional(), nativeGrantId: nativeChatGrantIdSchema.optional(), platform: nativeChatPlatformSchema.optional(),
});
type ComputerBinding = z.infer<typeof computerBindingSchema>;
type Location = { sessionId: string; directory?: string; taskId?: string };
export type ComputerRouting = {
  status(): Promise<ComputerStatus>;
  binding(location: Location): Promise<ComputerBinding | null>;
  select(location: Location, input: z.infer<typeof controlInput>, signal: AbortSignal): Promise<string>;
  permissions(location: Location, name: string, input: unknown, signal: AbortSignal, afterPrompt?: string): Promise<ComputerPermissions | null>;
  endTask?(taskId: string): Promise<void>;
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
    return `${target} Use the \`shell\` tool for commands and file operations on that computer. Each command starts a fresh ${shell} process and follows this chat's approval settings. Set \`workdir\` to an absolute path there. Use \`runs_on\` jobs for remote files, persistent sessions or background runs. Use \`runs_on\` with "this computer" when the person asks to switch back.`;
  }
  if (binding.shares) {
    const folders = binding.shares.folders.map(path => `${path} (${binding.shares?.writableFolders?.includes(path) ? "can edit" : "read-only"})`).join(", ");
    const network = binding.id === LOCAL_SANDBOX_ID ? "The guest has outbound internet access." : "The sandbox has no internet access.";
    return `This chat runs on ${binding.label}, inside its sandbox. Your file and shell tools work there in ${folders}. Other folders on that computer are not reachable. ${network} Use absolute paths on that computer.`;
  }
  return `This chat runs on ${binding.label}. Your file and shell tools work there, in ${binding.folder}. Use absolute paths on that computer; this machine's files are not there.`;
}

export function computerRouting(context: SandboxPluginContext, dependencies: ComputerRouting) {
  const tasks = new Map<string, string>();
  const prompted = new Set<string>();
  function endTask(sessionID: string) {
    const id = tasks.get(sessionID);
    tasks.delete(sessionID);
    if (id && prompted.delete(id)) void dependencies.endTask?.(id).catch(() => {});
  }
  const root = async (sessionID: string): Promise<Location> => {
    const seen = new Set<string>();
    while (context.session.get && !seen.has(sessionID) && seen.size < 32) {
      seen.add(sessionID);
      const session = await context.session.get({ sessionID });
      if (!session) break;
      if (!session.parentID) return { sessionId: sessionID, directory: session.location?.directory,
        ...(seen.size === 1 && tasks.has(sessionID) && { taskId: tasks.get(sessionID) }) };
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
    description: "For ‘run on Windows’ or ‘test on all my computers’, list with routes:true. Use jobs with exact IDs to run once in parallel without switching. Prefer sandbox; use native: IDs for host access (cmd.exe on Windows, /bin/sh on Mac/Linux). Independent native jobs may share a device. For all computers, also use normal shell in parallel when local. Report skipped devices, errors and exit status. Use follow for background jobs. Never retry uncertain results. Only for explicit switches use computer (regular) or change (native).",
    input: z.toJSONSchema(controlInput), options: { codemode: false },
    async execute(value: unknown, call: SandboxToolCall) {
      call.signal.throwIfAborted();
      const input = controlInput.parse(value);
      if (mode !== "off") throw new Error(computersSandboxConflict);
      if ([input.computer !== undefined, !!input.routes, !!input.jobs, !!input.follow, !!input.change].filter(Boolean).length > 1) throw new Error("Choose one: list, run, follow, switch, or rename.");
      if (input.jobs || input.change) {
        const location = await root(call.sessionID);
        const permission = context.permission;
        const source = call.messageID && call.id ? { type: "tool" as const, messageID: call.messageID, id: call.id } : null;
        if (closed || !source || !permission?.assert || await status() !== "enabled" || !await (permissionHook ??= installPermissionHook())) throw new Error(computerApprovalUnavailable);
        const common = { sessionID: call.sessionID, agent: call.agent, source, save: [] };
        async function recheck() {
          const current = await root(call.sessionID);
          if (closed || current.sessionId !== location.sessionId || current.directory !== location.directory || current.taskId !== location.taskId || await status() !== "enabled") throw new Error(computerBindingChanged);
          call.signal.throwIfAborted();
        }
        if (input.change) {
          if (location.sessionId !== call.sessionID) throw new Error("Request computer changes in the main chat.");
          const approval = await dependencies.permissions(location, "change_computer", input.change, call.signal);
          const [request] = approval?.requests ?? [];
          const action = input.change.renameTo ? "rename_computer" : "switch_computer";
          if (!approval || !request?.confirm || request.action !== action || approval.requests.length !== 1
            || !request.resources[0] || !approval.label.trim() || approval.autoRevision) throw new Error(computerApprovalUnavailable);
          call.signal.throwIfAborted();
          await permission.assert({ ...common, action, resources: request.resources, metadata: { computer: approval.label, openworkConfirmRemoteCommand: true } });
          await recheck();
          return dependencies.execute(location, approval, "change_computer", input.change, call.signal);
        }
        const jobs = input.jobs ?? [];
        const targets = new Set(jobs.map(job => job.computer));
        if (jobs.some(job => targets.has(`native:${job.computer}`))) throw new Error("Choose one command mode per computer.");
        const exclusive = jobs.filter(job => job.session || !nativeDeviceForBinding(job.computer));
        if (new Set(exclusive.map(job => job.computer)).size !== exclusive.length) throw new Error("Choose one command per computer for private shells or sandboxes.");
        const approvals = await Promise.allSettled(jobs.map(job => dependencies.permissions(location, "run_on", job, call.signal)));
        let previousDecision = Promise.resolve();
        const earlierPrompt = new Map<string, string>();
        const execute = async (index: number) => {
          const job = jobs[index];
          const prepared = approvals[index];
          if (!job || !prepared) throw new Error(computerApprovalUnavailable);
          if (prepared.status === "rejected") throw prepared.reason;
          const approval = prepared.value;
          const [request] = approval?.requests ?? [];
          const file = job.readFile ?? job.searchFile?.path ?? job.editFile?.path;
          const fileAction = job.editFile ? "edit" : job.searchFile ? "grep" : "read";
          const command = file ? approval?.fileCommand : job.session === "close" ? "exit" : job.command;
          if (!approval || !request || approval.requests.length !== 1 || request.action !== (file && !approval.native ? fileAction : "shell")
            || (approval.native && !command)
            || !!approval.native !== !!nativeDeviceForBinding(job.computer) || !approval.label.trim()) throw new Error(computerApprovalUnavailable);
          const resources = [...request.resources];
          if (job.searchFile && !approval.native) resources.push(job.searchFile.path);
          if (job.editFile && !approval.native) resources.push(`${JSON.stringify(job.editFile.oldString)} → ${JSON.stringify(job.editFile.newString)}`);
          if (job.editFile || job.searchFile) resources.unshift(job.editFile ? "Replace one exact match" : "Find literal text");
          if (command && !resources.includes(command)) resources.unshift(command);
          if (job.workdir && !approval.native) resources.push(`Working directory: ${JSON.stringify(job.workdir)}`);
          if (job.background) resources.push(job.timeout ? `Run in background for up to ${job.timeout / 1000} seconds` : "Run in background until completion or cancellation");
          else if (job.timeout) resources.push(`Timeout: ${job.timeout / 1000} seconds`);
          if (job.session) resources.push(`Private shell: ${job.session}`);
          let ticket = approval;
          const decision = previousDecision.then(async () => {
            call.signal.throwIfAborted();
            const prior = earlierPrompt.get(job.computer);
            if (prior && approval.native && !approval.autoRevision) {
              const current = await dependencies.permissions(location, "run_on", job, call.signal, prior);
              if (!current?.native || current.bindingId !== approval.bindingId || current.label !== approval.label) throw new Error(computerBindingChanged);
              ticket = current;
            }
            if (ticket.nativePrompt) {
              earlierPrompt.set(job.computer, ticket.nativePrompt.id);
              if (location.taskId) prompted.add(location.taskId);
            }
            if (file && approval.native) await permission.assert({ ...common, action: job.editFile ? "edit" : "read", resources: [file], metadata: { computer: approval.label } });
            if (job.searchFile && approval.native) await permission.assert({ ...common, action: "grep", resources: [job.searchFile.text], metadata: { computer: approval.label } });
            await permission.assert({
              ...common, action: request.action, resources,
              metadata: { computer: approval.label, command, cwd: job.workdir, oneOff: true, nativeShell: approval.native,
                ...(ticket.nativePrompt && location.sessionId === call.sessionID && { nativePrompt: ticket.nativePrompt }),
                ...(!ticket.native || !ticket.autoRevision ? { openworkConfirmRemoteCommand: true } : {}) },
            });
          });
          previousDecision = decision.catch(() => {});
          await decision;
          await recheck();
          const result = await dependencies.execute(location, ticket, "run_on", job, call.signal);
          const output = result.content.map(c => c.text).join("\n");
          const exit = result.metadata?.exitCode;
          const status = typeof exit === "number" && (!approval.native || (exit === 0 && !result.metadata?.truncated))
            ? ` Exit code: ${exit}.` : "";
          const limit = !approval.native && result.metadata?.truncated ? " Output truncated." : "";
          return `${JSON.stringify(approval.label)} [${job.computer}]${status}${limit}\n${output}`;
        };
        const order = approvals.map((result, index) => ({ index, auto: result.status === "fulfilled" && !!result.value?.autoRevision }));
        const runs = order.sort((a, b) => Number(b.auto) - Number(a.auto)).map(({ index }) => ({ index, run: execute(index) }));
        const results = await Promise.allSettled(runs.sort((a, b) => a.index - b.index).map(item => item.run));
        return { content: results.map((result, index) => {
          const prepared = approvals[index];
          const label = prepared?.status === "fulfilled" && prepared.value ? `${JSON.stringify(prepared.value.label)} ` : "";
          const text = result.status === "fulfilled" ? result.value
            : `${label}[${jobs[index]?.computer ?? "Computer"}]: ${result.reason instanceof Error ? result.reason.message : "Could not verify execution. Check before retrying."}`;
          return { type: "text", text };
        }) };
      }
      const text = await dependencies.select(await root(call.sessionID), input, call.signal);
      return { content: [{ type: "text", text }] };
    },
  });
  const routes = (id: string) => routedComputerTool(id) !== undefined;
  const status = () => dependencies.status().catch((): ComputerStatus => "unavailable");
  const installPermissionHook = () => context.permission?.hook?.("evaluate", async event => {
    if (event.metadata?.openworkConfirmRemoteCommand === true && event.effect === "allow") event.effect = "ask";
  });
  let permissionHook: ReturnType<typeof installPermissionHook>;
  let closed = false;
  return {
    control, routes, bindingFor, assertNotNative, status, endTask,
    beginTask(sessionID: string) {
      endTask(sessionID);
      tasks.set(sessionID, crypto.randomUUID());
      if (tasks.size > 512) {
        const oldest = tasks.keys().next();
        if (!oldest.done) endTask(oldest.value);
      }
    },
    async close() {
      closed = true;
      for (const id of tasks.keys()) endTask(id);
      await (await permissionHook)?.dispose();
    },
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
      if (approval.nativePrompt && location.taskId) prompted.add(location.taskId);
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
            computer: approval.label, ...(confirm && !(native && approval.autoRevision) ? { openworkConfirmRemoteCommand: true } : {}),
            ...(native && approval.nativePrompt && location.sessionId === call.sessionID && { nativePrompt: approval.nativePrompt }),
            ...(nativeInput ? { nativeShell: true, command: nativeInput.command, ...(nativeInput.workdir !== undefined ? { cwd: nativeInput.workdir } : {}) } : {}),
          },
        });
      }
      call.signal.throwIfAborted();
      if (native) await assertNativeAvailable();
      const currentLocation = await root(call.sessionID);
      if (native && (currentLocation.taskId !== location.taskId || currentLocation.sessionId !== location.sessionId
        || currentLocation.directory !== location.directory)) throw new Error(computerBindingChanged);
      if (closed) throw new Error(computerApprovalUnavailable);
      call.signal.throwIfAborted();
      return dependencies.execute(currentLocation, approval, id, value, call.signal);
    },
  };
}
