import { isDeepStrictEqual } from "node:util";
import type { SandboxHandle, SandboxProvider } from "@openwork/sandbox";
import { createExtensionBindings } from "@openwork/types/extension-points";

export type WorkspaceSandboxRequest = Readonly<{
  workspaceId: string;
  mounts: readonly Readonly<{ hostPath: string; guestPath: string; access: "ro" | "rw" }>[];
  egress: "none" | "all";
  signal: AbortSignal;
}>;

export type WorkspaceSandboxProvider = Readonly<{
  version: 1;
  workspaceId: string;
  providerId: string;
  revision: string;
  open: (request: WorkspaceSandboxRequest) => Promise<SandboxProvider>;
}>;

export function workspaceSandboxProviders(providers: readonly WorkspaceSandboxProvider[]) {
  return createExtensionBindings<WorkspaceSandboxProvider>(
    { id: "sandbox.provider", version: 1, kind: "provider" },
    providers.map(({ version, providerId, workspaceId, revision, open }) => {
      if (typeof open !== "function" || typeof providerId !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(providerId)
        || typeof revision !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(revision)
        || typeof workspaceId !== "string" || !/^[\w-][\w.-]{0,159}$/.test(workspaceId)) {
        throw new Error("Invalid sandbox.provider registration");
      }
      return { version, key: workspaceId, value: Object.freeze({ version, workspaceId, providerId, revision, open }) };
    }),
  );
}

export async function openWorkspaceSandbox(
  binding: WorkspaceSandboxProvider, input: WorkspaceSandboxRequest, key: string,
): Promise<SandboxProvider> {
  const mounts = Object.freeze(input.mounts.map(({ hostPath, guestPath, access }) => Object.freeze({ hostPath, guestPath, access })));
  const provider = await binding.open(Object.freeze({ ...input, mounts }));
  input.signal.throwIfAborted();
  const capabilities = provider.describe();
  const platform = capabilities.platform;
  if (provider.id !== binding.providerId || !capabilities.exec || !capabilities.stopResume
    || platform?.os !== "linux" || (platform.isolation !== "vm" && platform.isolation !== "microvm")
    || !provider.blocks?.run || !provider.blocks.files) {
    throw new Error("Unsupported workspace sandbox provider");
  }

  function check(handle: SandboxHandle, original?: SandboxHandle): SandboxHandle {
    if (handle.ref.providerId !== binding.providerId || handle.name !== key
      || (original && !isDeepStrictEqual(original.ref, handle.ref))) {
      throw new Error("Unexpected workspace sandbox handle");
    }
    return handle;
  }

  return {
    id: provider.id, blocks: provider.blocks, storage: provider.storage,
    describe: () => capabilities,
    currentImage: () => provider.currentImage(),
    find: async query => {
      const found = await provider.find(query);
      return found && check(found);
    },
    create: async (spec, options) => check(await provider.create(spec, options)),
    inspect: async handle => check(await provider.inspect(check(handle)), handle),
    start: (handle, options) => provider.start(check(handle), options),
    stop: (handle, options) => provider.stop(check(handle), options),
    destroy: (handle, options) => provider.destroy(check(handle), options),
    exec: (handle, spec) => provider.exec(check(handle), spec),
    get: ref => provider.get(ref),
    list: query => provider.list(query),
    endpoint: (handle, port, options) => provider.endpoint(check(handle), port, options),
  };
}
