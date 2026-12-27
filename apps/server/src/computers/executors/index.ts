import type { SandboxProvider } from "@openwork/sandbox";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import {
  computerWholeVmScopeSchema, isExecutableVmProvider, type COMPUTER_EXECUTABLE_VM_PROVIDERS,
  type ComputerAuthorizeResponse, type ComputerGrantScope, type ComputerToolCall,
} from "@openwork/types/den/computers";
import { remoteDeviceRegisterRequestSchema } from "@openwork/types/den/remote-devices";
import { createExtensionBindings, type ExtensionBinding } from "@openwork/types/extension-points";
import type { SandboxToolResult } from "../../sandbox-tool-host.js";
import type { ComputerBinding } from "../bindings.js";
import type { ComputerSourceQueue } from "../den.js";
import { computerBindingChanged, computerCannotTakeWork, computerOutcomeUnknown } from "../messages.js";
import { nativeTargetPrefix } from "../native-chat.js";
import { queueExecutor } from "./queue.js";
import { sandboxExecutor, type SandboxExecutorAdapter } from "./sandbox.js";

export type ComputerExecutorRequest = {
  id: string;
  label: string;
  call: ComputerToolCall;
  signal: AbortSignal;
  connection?: ComputerAuthorizeResponse["connection"];
  scope?: ComputerGrantScope | null;
};
export type ComputerExecutorDeps = {
  env?: NodeJS.ProcessEnv;
  providerFactory?: (adapter: SandboxExecutorAdapter, apiKey: string, env: NodeJS.ProcessEnv) => Promise<SandboxProvider>;
  queue?: ComputerSourceQueue | null;
};
export interface ComputerExecutor {
  run(request: ComputerExecutorRequest, deps: ComputerExecutorDeps): Promise<SandboxToolResult>;
}

const builtins: readonly ExtensionBinding<ComputerExecutor>[] = [
  { version: 1, key: "daytona", value: sandboxExecutor({
    name: "Daytona", key: "DAYTONA_API_KEY", ref: sandboxId => ({ sandboxId }),
    async create(apiKey, env) {
      const { createDaytonaProvider } = await import("@openwork/sandbox-daytona");
      return createDaytonaProvider({
        apiKey, apiUrl: env.DAYTONA_API_URL?.trim() || "https://app.daytona.io/api", target: env.DAYTONA_TARGET?.trim() || undefined,
        snapshot: null, image: "", resources: { cpu: 1, memoryGb: 1, diskGb: 1 },
        pollIntervalMs: 1_000, helperCreateTimeoutMs: 60_000, platform: { os: "linux", isolation: "container" },
      });
    },
  }) },
  { version: 1, key: "freestyle", value: sandboxExecutor({
    name: "Freestyle", key: "FREESTYLE_API_KEY", ref: vmId => ({ vmId }),
    async create(apiKey) {
      const { createFreestyleProvider } = await import("@openwork/sandbox-freestyle");
      return createFreestyleProvider({ apiKey, snapshot: "", firewall: { rules: [] } });
    },
  }) },
  { version: 1, key: "openwork_desktop", value: queueExecutor },
];
const unsupported = Object.freeze<ComputerExecutor>({ async run({ label }) { throw new Error(computerCannotTakeWork(label)); } });

type VmProvider = typeof COMPUTER_EXECUTABLE_VM_PROVIDERS[number];
export type ComputerExecutorProvider = ExtensionBinding<ComputerExecutor> & {
  readonly target: Readonly<{ id: string; provider: VmProvider; externalId: string }>;
};

export function createComputerExecutor(providers: readonly ComputerExecutorProvider[] = []) {
  const executors = createExtensionBindings<ComputerExecutor["run"]>(
    { id: "computer.executor", version: 1, kind: "provider" },
    [...builtins, ...providers].map(({ version, key, value }) => {
      if (typeof value?.run !== "function") throw new Error("Invalid computer executor");
      return { version, key, value: value.run.bind(value) };
    }),
  );
  const targets = new Map<string, { key: string; provider: VmProvider; externalId: string }>();
  for (const { key, target: { id, provider, externalId } } of providers) {
    const parsed = remoteDeviceRegisterRequestSchema.shape.externalId.safeParse(externalId);
    if (typeof id !== "string" || !id || id !== id.trim() || id === THIS_COMPUTER_ID || id === LOCAL_SANDBOX_ID || id.startsWith(nativeTargetPrefix)
      || !isExecutableVmProvider(provider) || !parsed.success || parsed.data !== externalId
      || key === LOCAL_SANDBOX_PROVIDER) {
      throw new Error("Invalid computer executor target");
    }
    if (targets.has(id)) throw new Error("Duplicate computer executor target");
    targets.set(id, { key, provider, externalId });
  }

  return (provider: string, binding?: ComputerBinding): ComputerExecutor => {
    if (provider !== "openwork_desktop" && !isExecutableVmProvider(provider)) return unsupported;
    const target = binding && targets.get(binding.id);
    const run = executors.get(target?.key ?? provider);
    if (!run) return unsupported;
    if (!binding || !target) return { run };
    if (binding.kind !== "registered_vm" || binding.provider !== target.provider || provider !== target.provider) {
      throw new Error(computerBindingChanged);
    }
    return { async run(request) {
      const { id, connection, scope, signal } = request;
      const consent = computerWholeVmScopeSchema.safeParse(scope);
      if (id !== binding.id || connection?.provider !== provider || connection.externalId !== target.externalId
        || !consent.success || consent.data.folders[0] !== binding.folder) {
        throw new Error(computerBindingChanged);
      }
      signal.throwIfAborted();
      try { return await run(request, {}); }
      catch { throw new Error(computerOutcomeUnknown(request.label, signal.aborted)); }
    } };
  };
}

export const computerExecutor = createComputerExecutor();
