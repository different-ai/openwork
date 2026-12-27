# Choose a sandbox provider for one workspace

`sandbox.provider` selects the implementation behind the existing local
sandbox tools. Use it for a trusted self-hosted build with a different
Linux VM manager or a private image. This is separate from selecting an
already registered computer with `computer.executor`.

Start with the OpenWork adapter and a pinned guest image. Save this module
beside `apps/server/src/mods/kit.ts`. Replace `ws_example` with your actual
workspace ID. Use the [server installation list](extension-source.md) or
pass the same contributions as `sandboxProviders` to `startEmbeddedServer`.

```ts
import { defineExtension } from "./kit.js";
import { sandboxImagePin } from "../packaged-sandbox-assets.js";

export default defineExtension({
  id: "project-guest", version: 1,
  contributes: {
    "sandbox.provider": [{
      version: 1, workspaceId: "ws_example",
      providerId: "microsandbox", revision: "guest-1",
      async open({ mounts, egress, signal }) {
        const { createMicrosandboxProvider } = await import("@openwork/sandbox-microsandbox");
        signal.throwIfAborted();
        return createMicrosandboxProvider({
          image: sandboxImagePin().reference, network: { egress }, mounts,
        });
      },
    }],
  },
});
```

The example needs the local microVM runtime and its guest image. For a
different manager, return a [SandboxProvider](../packages/sandbox/src/provider.ts)
with the registered ID, Linux VM or microVM isolation, stop and resume,
exec, and the `run` and `files` blocks. Return the idempotency key as the
handle name. Keep the provider and guest reference stable on inspection.
Change the revision when you change the image or provider configuration.

The host authorizes access before calling `open`, resolves folder grants
and passes a frozen mount list, network rule and preparation signal.
The provider must enforce every mount and the egress rule, or refuse.
These are operator-trusted adapters: the host can check capabilities and
guest identity but cannot attest to a hypervisor's isolation. The local
sandbox selection can allow internet access while ordinary sandbox tools
have no egress. The host uses separate guest names for each case.

The runtime owns lookup, creation, readiness checks, resume, stop and
replacement. A changed grant replaces the guest. A failed command never
falls back to a host shell or a second provider. Check an uncertain
outcome before retrying. Unbound workspaces use the existing runtime.
To revert, remove the registration, rebuild and restart. Shut down or
remove leftover guests in the previous provider.
