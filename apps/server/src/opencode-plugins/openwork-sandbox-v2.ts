import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  SANDBOX_TOOL_NAMES,
  sandboxToolDescriptions,
  sandboxToolSchemas,
  type SandboxToolCall,
  type SandboxToolName,
} from "../sandbox-tool-host.js";
import { mcpNamespace } from "../opencode-v2-mcp-readiness.js";
import { providerSchemaProblems } from "./provider-safe-tool-schema.js";
import { localCheck } from "../local-checks.js";
import { reviewHostResult } from "./presentation-review-v2.js";

import {
  computerBindingSchema, computerInstruction, computerRouting, computerStatusSchema,
  nativeBlocksTool, type ComputerRouting,
} from "./computer-routing-v2.js";
import { computerBindingChanged, computerOutcomeUnknown } from "../computers/messages.js";
import { isNativeChatBinding, nativeShellToolInput } from "../computers/native-chat.js";
import { computerPermissionsSchema, nativeChatSandboxConflict } from "../computers/permissions.js";

const modeSchema = z.enum(["off", "tools", "only"]);
export type SandboxToolMode = z.infer<typeof modeSchema>;
const keptSchema = z.object({
  connectors: z.array(z.object({ name: z.string(), url: z.string() }).strict()),
  skills: z.boolean(),
}).strict();
export type SandboxKept = z.infer<typeof keptSchema>;
const nothingKept: SandboxKept = { connectors: [], skills: false };
const SKILL_TOOL = "skill";
const CONNECTOR_WAIT_MS = 5_000;
const resultSchema = z.object({
  content: z.array(z.object({ type: z.literal("text"), text: z.string().max(32_000) })).max(8),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type SandboxEngineResult = z.infer<typeof resultSchema>;
export type SandboxNativeTool = {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options: { codemode: boolean };
  execute(input: unknown, call: SandboxToolCall): Promise<SandboxEngineResult>;
};
type Registration = { dispose(): Promise<void> };
export type SandboxInferenceEvent = {
  sessionID?: string;
  tools: Record<string, unknown>;
  system: { type?: "text"; text: string; metadata?: Record<string, unknown> }[];
};
const instructionMetadata = z.object({
  experimental: z.object({
    instructions: z.array(z.object({ key: z.string(), text: z.string() }).passthrough()),
  }).passthrough(),
}).passthrough();

function removeHostCatalog(event: SandboxInferenceEvent) {
  const worktreeGuidance = "When you create a worktree outside the current working directory and intend to use it as your primary working directory, consider using `execute` to call `tools.opencode.session.move` and make the worktree the session's working directory.";
  for (let index = event.system.length - 1; index >= 0; index--) {
    const part = event.system[index]!;
    if (part.text === worktreeGuidance && part.metadata === undefined) {
      event.system.splice(index, 1);
      continue;
    }
    const parsed = instructionMetadata.safeParse(part.metadata);
    if (!parsed.success) continue;
    const sources = parsed.data.experimental.instructions;
    for (const source of sources) {
      if (source.key !== "core/codemode" || !source.text) continue;
      const start = part.text.indexOf(source.text);
      if (start < 0) throw new Error("OpenWork couldn’t verify which tools were safe to offer. Restart OpenWork and send your message again.");
      part.text = part.text.slice(0, start) + part.text.slice(start + source.text.length);
    }
    part.metadata = { ...parsed.data, experimental: {
      ...parsed.data.experimental, instructions: sources.filter(source => source.key !== "core/codemode"),
    } };
  }
}
export type HostNativeTool = {
  output?: unknown;
  name: string; description: string; input: Record<string, unknown> | ((...args: never[]) => unknown); options?: { codemode?: boolean; namespace?: string; permission?: string };
  execute(input: unknown, call: SandboxToolCall): Promise<unknown>;
};
type CatalogEntry = Partial<HostNativeTool> & { id: string };
const guestToolId = (name: SandboxToolName) => `sandbox_${name}`;
export type SandboxPluginContext = {
  options: unknown;
  location?: { directory?: string };
  tool: {
    transform(callback: (editor: { list(): readonly CatalogEntry[]; remove(id: string): void; add(tool: HostNativeTool): void }) => void): Promise<Registration>;
    reload(): Promise<void>;
    hook?(name: "execute.before", callback: (event: { readonly tool: string; readonly sessionID?: string }) => Promise<void>): Promise<Registration>;
  };
  mcp?: {
    transform(callback: (editor: { list(): Iterable<readonly [string, unknown]>; set(name: string, config: Record<string, unknown>): void }) => void): Promise<Registration>;
    reload?(): Promise<void>;
  };
  permission?: {
    assert(input: {
      sessionID: string; agent?: string;
      source: { type: "tool"; messageID: string; id: string };
      action: string; resources: string[]; save: string[]; metadata: Record<string, unknown>;
    }): Promise<void>;
    hook?(name: "evaluate", callback: (event: {
      readonly action: string; readonly metadata?: Record<string, unknown>; effect: "allow" | "ask" | "deny";
    }) => Promise<void>): Promise<Registration>;
  };
  session: {
    get?(input: { sessionID: string }): Promise<{ parentID?: string; location?: { directory?: string } } | undefined>;
    hook: {
    (name: "prompt", callback: () => Promise<void>): Promise<Registration>;
    (name: "context" | "generate" | "compaction", callback: (event: SandboxInferenceEvent) => Promise<void>): Promise<Registration>;
  } };
};
export type SandboxPluginDependencies = {
  status(): Promise<SandboxToolMode>;
  kept?(): Promise<SandboxKept>;
  computers?: ComputerRouting;
  prewarm?(): Promise<void>;
  assertHostExecution?(): Promise<void>;
  officeVisualReviewEnabled?(): Promise<boolean>;
  acquireCheck?(call: SandboxToolCall): Promise<((detached: boolean) => Promise<void>) | undefined>;
  projectConfigDisabled?: boolean;
  execute(name: SandboxToolName, input: unknown, call: SandboxToolCall): Promise<SandboxEngineResult>;
};

export async function setupSandboxTools(context: SandboxPluginContext, dependencies: SandboxPluginDependencies) {
  let mode: SandboxToolMode;
  try { mode = modeSchema.parse(await dependencies.status()); }
  catch { mode = "only"; }
  let lastKnownMode = mode;
  const computers = dependencies.computers ? computerRouting(context, dependencies.computers) : undefined;
  let computerStatus = await computers?.status() ?? "off";
  const readMode = async (): Promise<SandboxToolMode> => {
    lastKnownMode = modeSchema.parse(await dependencies.status());
    return lastKnownMode;
  };
  const offeredMode = (): Promise<SandboxToolMode> => readMode().catch(() => lastKnownMode === "only" ? "only" : "off");
  let closed = false;
  const assertProjectIsolation = () => {
    if (dependencies.projectConfigDisabled === false) throw new Error("Restart OpenWork to apply your sandbox setting, then try again. Nothing ran.");
  };
  const hooksAvailable = !!context.tool.hook && !!context.mcp;
  if (mode === "only" && !hooksAvailable) throw new Error("OpenWork couldn’t enforce your sandbox setting. Restart OpenWork and try again.");
  let mcpMode = mode;
  const readKept = async (): Promise<SandboxKept> => keptSchema.parse(await dependencies.kept?.() ?? nothingKept);
  const offeredKept = (current: SandboxToolMode): Promise<SandboxKept> => current === "only" ? readKept().catch(() => nothingKept) : Promise.resolve(nothingKept);
  let kept = await offeredKept(mode);
  const keptTools = new Map<string, string | undefined>();
  const keepsTool = (access: SandboxKept, id: string, namespace: string | undefined) => namespace === undefined
    ? id === SKILL_TOOL && access.skills
    : access.connectors.some(connector => mcpNamespace(connector.name) === namespace);
  const guard = await context.tool.hook?.("execute.before", async event => {
    if (event.sessionID && nativeBlocksTool(event.tool)) await computers?.assertNotNative(event.sessionID);
    if (SANDBOX_TOOL_NAMES.some(name => event.tool === name) || (event.tool === "runs_on" && computerStatus === "enabled")) return;
    if (keptTools.has(event.tool) && keepsTool(await readKept(), event.tool, keptTools.get(event.tool))) return;
    if (dependencies.assertHostExecution) return dependencies.assertHostExecution();
    if (modeSchema.parse(await dependencies.status()) === "only") {
      throw new Error("This tool can’t run with your sandbox setting. Use the sandbox tools instead.");
    }
  });
  const servers = await context.mcp?.transform(editor => {
    if (mode !== "only") return;
    for (const [name, value] of editor.list()) {
      const remote = z.object({ type: z.literal("remote"), url: z.string() }).safeParse(value);
      if (remote.success && kept.connectors.some(connector => connector.name === name && connector.url === remote.data.url)) continue;
      if (typeof value === "object" && value !== null && !Array.isArray(value)) editor.set(name, { ...value, disabled: true });
      else editor.set(name, { disabled: true });
    }
  });
  const definitions = SANDBOX_TOOL_NAMES.map(name => ({ name, input: z.toJSONSchema(sandboxToolSchemas[name]) }));
  for (const definition of definitions) {
    const problems = providerSchemaProblems(definition.input);
    if (problems.length) throw new Error(`Unsafe sandbox tool schema for ${definition.name}: ${problems.join(", ")}`);
  }
  const reviewDecks = mode !== "only" && await dependencies.officeVisualReviewEnabled?.().catch(() => false);
  const registration = await context.tool.transform(editor => {
    const catalogMode = mode;
    keptTools.clear();
    if (catalogMode === "only") {
      for (const { id, ...tool } of editor.list()) {
        editor.remove(id);
        const namespace = tool.options?.namespace;
        const { name, description, input, execute } = tool;
        if (!keepsTool(kept, id, namespace) || !name || description === undefined || !input || !execute) continue;
        keptTools.set(id, namespace);
        editor.add({ ...tool, name, description, input, execute, options: { ...tool.options, codemode: false } });
      }
    } else {
      for (const original of editor.list()) {
        const execute = original.execute;
        if (!execute || !original.name || original.description === undefined || !original.input) throw new Error("OpenWork couldn’t check its tools. Update OpenWork and try again.");
        editor.remove(original.id);
        const computerOutput = catalogMode === "off" && computerStatus === "enabled" && computers?.routes(original.id);
        const description = reviewDecks && original.id === "shell"
          ? `${original.description} When generating or correcting a PowerPoint, include the exact quoted .pptx output path in the command or print it in quotes for automatic slide review. Inspect the images, fix problems and regenerate before delivery.`
          : original.description;
        editor.add({ ...original, ...(computerOutput ? { output: {} } : {}), name: original.name, description, input: original.input, async execute(input, call) {
          if (dependencies.assertHostExecution) await dependencies.assertHostExecution();
          else if (await dependencies.status() === "only") throw new Error("This tool can’t run with your current sandbox setting. Nothing ran.");
          const result = await computers?.execute(original.id, input, call, computerStatus, readMode, catalogMode);
          if (result) return computerOutput ? { ...result, output: {} } : result;
          const finish = original.id === "shell" && call.id && localCheck(input)
            ? await dependencies.acquireCheck?.(call) : undefined;
          const started = Date.now();
          let hostResult: unknown;
          try {
            if (finish) {
              call.signal.throwIfAborted();
              await dependencies.assertHostExecution?.();
              if (closed || await computers?.bindingFor(call.sessionID)) throw new Error(computerBindingChanged);
              call.signal.throwIfAborted();
            }
            hostResult = await execute(input, call);
          } finally {
            if (finish) {
              const running = z.object({ metadata: z.object({ status: z.literal("running") }) }).safeParse(hostResult).success;
              await finish(running || call.signal.aborted).catch(() => undefined);
            }
          }
          if (!dependencies.officeVisualReviewEnabled || !context.location?.directory || call.signal.aborted) return hostResult;
          return reviewHostResult(original.id, input, hostResult, context.location.directory, started, dependencies.officeVisualReviewEnabled);
        } });
      }
    }
    if (computerStatus === "enabled" && computers) editor.add(computers.control(catalogMode));
    if (catalogMode === "off") return;
    for (const definition of definitions) {
      const name = definition.name;
      editor.add({
        name: guestToolId(name),
        description: sandboxToolDescriptions[name],
        input: definition.input,
        options: { codemode: false, ...(catalogMode === "only" ? { permission: name } : {}) },
        async execute(input, call) {
          call.signal.throwIfAborted();
          if (closed) throw new Error("The sandbox has closed. Reopen OpenWork and try again.");
          const current = await readMode();
          if (current === "only") assertProjectIsolation();
          await computers?.assertNotNative(call.sessionID, current === "off" ? undefined : nativeChatSandboxConflict);
          call.signal.throwIfAborted();
          const parsed = sandboxToolSchemas[name].parse(input);
          return resultSchema.parse(await dependencies.execute(name, parsed, call));
        },
      });
    }
  });
  let prompt: Registration;
  try {
    prompt = await context.session.hook("prompt", async () => {
      const next = await offeredMode();
      const previousComputerStatus = computerStatus;
      computerStatus = await computers?.status() ?? "off";
      const controlsChanged = (previousComputerStatus === "enabled") !== (computerStatus === "enabled");
      if (next !== "off") void dependencies.prewarm?.().catch(() => undefined);
      if (next === "only") assertProjectIsolation();
      if (next === "only" && !hooksAvailable) throw new Error("Restart OpenWork to apply your sandbox setting, then send your message again.");
      const nextKept = await offeredKept(next);
      const keptChanged = JSON.stringify(nextKept) !== JSON.stringify(kept);
      if (keptChanged || (next !== mcpMode && (next === "only" || mcpMode === "only"))) {
        if (!context.mcp?.reload) throw new Error("Restart OpenWork to apply your sandbox setting to connected tools, then try again.");
        mode = next;
        kept = nextKept;
        const reload = context.mcp.reload();
        if (next === mcpMode) await Promise.race([reload, delay(CONNECTOR_WAIT_MS, undefined, { ref: false })]);
        else await reload;
        mcpMode = next;
        await context.tool.reload();
      }
      if (closed || (next === mode && !controlsChanged)) return;
      const previous = mode;
      mode = next;
      try { await context.tool.reload(); } catch (error) {
        mode = previous;
        computerStatus = previousComputerStatus;
        throw error;
      }
    });
  } catch (error) {
    await registration.dispose();
    throw error;
  }
  const inference: Registration[] = [];
  for (const name of ["context", "generate", "compaction"] satisfies ("context" | "generate" | "compaction")[]) {
    inference.push(await context.session.hook(name, async event => {
      const current = await readMode().catch(() => lastKnownMode);
      if (process.platform === "win32" && name === "context" && current !== "off") {
        event.system.push({ type: "text", text: "For Linux sandbox tools, use /workspace for the project. Other authorized Windows folders use /mnt/<lowercase drive>/<path>, for example /mnt/d/Reference for D:\\Reference. Only granted folders are mounted." });
      }
      const binding = event.sessionID && computers ? await computers.bindingFor(event.sessionID).catch(() => null) : null;
      const native = isNativeChatBinding(binding);
      if (name === "context" && binding && (native || (current === "off" && computerStatus === "enabled"))) {
        event.system.push({ type: "text", text: computerInstruction(binding, current, computerStatus) });
      }
      if (current !== "only") {
        if (native) {
          for (const id of Object.keys(event.tools)) {
            if (nativeBlocksTool(id) || (id === "shell" && (current !== "off" || computerStatus !== "enabled"))) delete event.tools[id];
          }
          if (event.tools.shell) event.tools.shell = {
            description: "Run a foreground command on the selected computer with its installed programs, files and network. Workdir is a path on that computer. This chat’s command approval settings apply.",
            input: nativeShellToolInput,
          };
        }
        return;
      }
      assertProjectIsolation();
      removeHostCatalog(event);
      const guestTools = SANDBOX_TOOL_NAMES.map(name => ({ name, tool: event.tools[guestToolId(name)] }));
      for (const id of Object.keys(event.tools)) if (native || !keptTools.has(id)) delete event.tools[id];
      if (!native) for (const { name, tool } of guestTools) if (tool) event.tools[name] = tool;
      if (computerStatus === "enabled" && computers) {
        const control = computers.control(current);
        event.tools[control.name] = { description: control.description, input: control.input };
      }
    }));
  }
  return async () => {
    closed = true;
    try { for (const hook of inference) await hook.dispose(); await prompt.dispose(); await computers?.close(); } finally {
      try { await registration.dispose(); } finally { await servers?.dispose(); await guard?.dispose(); }
    }
  };
}

export default {
  id: "openwork.sandbox",
  async setup(context: SandboxPluginContext) {
    const options = z.object({ url: z.string().url(), token: z.string().min(1), computers: z.boolean().optional() }).strict().parse(context.options);
    const url = new URL(options.url);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.username || url.password || url.hash) throw new Error("OpenWork couldn’t connect to the sandbox on this computer.");
    const directory = context.location?.directory;
    if (!directory) throw new Error("Open a project folder in OpenWork before using the sandbox.");
    const request = async (body: Record<string, unknown>, signal?: AbortSignal, lostReply?: () => string): Promise<unknown> => {
      const transportError = (error: unknown): never => { throw lostReply ? new Error(lostReply()) : error; };
      const response = await fetch(url, {
        method: "POST", redirect: "error", signal: signal ?? AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${options.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ directory, ...body }),
      }).catch(transportError);
      if (!response.ok) {
        const failure = z.object({ error: z.string() }).safeParse(await response.json().catch(() => null));
        throw new Error(failure.success ? failure.data.error.slice(0, 500) : lostReply?.() ?? "The sandbox request failed. Try again. Nothing ran on this computer.");
      }
      return response.json().catch(transportError);
    };
    return setupSandboxTools(context, {
      projectConfigDisabled: ["1", "true"].includes(process.env.OPENCODE_CONFIG_PROJECT_DISABLE?.toLowerCase() ?? ""),
      ...(options.computers ? { computers: {
        async status() { return z.object({ status: computerStatusSchema }).parse(await request({ operation: "computers-status" })).status; },
        async binding(location) {
          return z.object({ binding: computerBindingSchema.nullable() }).parse(await request({ operation: "computer-binding", ...location, directory: location.directory ?? directory })).binding;
        },
        async select(location, input, signal) {
          return z.object({ text: z.string() }).parse(await request({ operation: "computer-select", ...location, directory: location.directory ?? directory, input }, signal)).text;
        },
        async permissions(location, name, input, signal) {
          return z.object({ approval: computerPermissionsSchema.nullable() }).parse(await request({ operation: "computer-permissions", ...location, directory: location.directory ?? directory, name, input }, signal)).approval;
        },
        async execute(location, { bindingId, label, autoRevision, accessVersion, approvalNonce }, name, input, signal) {
          const lostReply = () => computerOutcomeUnknown(label, signal.aborted);
          const response = await request({ operation: "computer-execute", ...location, directory: location.directory ?? directory, bindingId, autoRevision, accessVersion, approvalNonce, name, input }, signal, lostReply);
          const parsed = z.object({ result: resultSchema }).safeParse(response);
          if (!parsed.success) throw new Error(lostReply());
          return parsed.data.result;
        },
      } } : {}),
      async status() { return z.object({ mode: modeSchema }).strict().parse(await request({ operation: "status" })).mode; },
      async kept() { return keptSchema.parse(await request({ operation: "kept" })); },
      async prewarm() { await request({ operation: "prompt" }); },
      async acquireCheck(call) {
        const response = await request({ operation: "check-start", sessionId: call.sessionID, callId: call.id }, call.signal);
        const { permit } = z.object({ permit: z.uuid().nullish() }).parse(response);
        if (permit === undefined) return;
        return async detached => {
          if (permit === null) return;
          await request({ operation: "check-finish", input: { permit, detached } }, AbortSignal.timeout(2000));
        };
      },
      async officeVisualReviewEnabled() {
        const response = await request({ operation: "office-review-enabled" }, AbortSignal.timeout(2_000));
        return z.object({ enabled: z.boolean() }).parse(response).enabled;
      },
      async assertHostExecution() { z.object({ allowed: z.literal(true) }).strict().parse(await request({ operation: "host" })); },
      async execute(name, input, call) {
        return resultSchema.parse(await request({ operation: "execute", name, input, sessionId: call.sessionID, ...(call.id ? { callId: call.id } : {}) }, call.signal));
      },
    });
  },
};
