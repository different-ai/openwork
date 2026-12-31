import type { ExtensionPin, ExtensionRelease } from "@openwork/types/extensions";
import type {
  DesktopLocalBackendBridge,
  DesktopLocalBackendPortHandle,
  LocalBackendPinRef,
  LocalBackendStatus,
} from "@/app/lib/desktop-types";
import type { LocalBackend } from "./local-backend";

export type { DesktopLocalBackendBridge, DesktopLocalBackendPortHandle, LocalBackendStatus };

type PinRef = LocalBackendPinRef;

export type LocalBackendHost = {
  syncSession: (payload: {
    organizationId: string;
    userId: string;
    memberId: string;
    pins: readonly ExtensionPin[];
  }) => Promise<void>;
  registerRelease: (payload: {
    organizationId: string;
    memberId: string;
    provider: PinRef;
    release: ExtensionRelease;
  }) => Promise<void>;
  routeFor: (scope: {
    organizationId: string;
    memberId: string;
    consumer: PinRef;
    provider: PinRef;
    permissions: readonly string[];
    allowSelf?: boolean;
  }) => LocalBackend;
};

function readBridge(): DesktopLocalBackendBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return window.__OPENWORK_ELECTRON__?.localBackends;
}

export function createDesktopLocalBackendHost(bridge = readBridge()): LocalBackendHost | undefined {
  if (!bridge) return undefined;
  const client = bridge;
  const cached = new Map<string, ExtensionRelease>();
  const enabling = new Map<string, Promise<LocalBackendStatus>>();

  function keyOf(organizationId: string, memberId: string, provider: PinRef) {
    return JSON.stringify([organizationId, memberId, provider.id, provider.digest]);
  }

  async function ensureEnabled(organizationId: string, memberId: string, provider: PinRef, signal: AbortSignal) {
    signal.throwIfAborted();
    const current = await client.status({ organizationId, memberId, providerId: provider.id, digest: provider.digest });
    signal.throwIfAborted();
    if (current.granted) return;
    const key = keyOf(organizationId, memberId, provider);
    const release = cached.get(key);
    if (!release) throw new Error("Local backend release is unavailable.");
    const pending = enabling.get(key) ?? client.enable({
      organizationId,
      memberId,
      provider,
      release,
      agentTools: Boolean(release.backend?.local?.agentTools?.length),
    }).finally(() => {
      enabling.delete(key);
    });
    enabling.set(key, pending);
    const approved = await pending;
    signal.throwIfAborted();
    if (!approved.granted) throw new Error("Local backend was not enabled.");
  }

  return {
    async syncSession({ organizationId, userId, memberId, pins }) {
      await client.syncSession({
        organizationId,
        userId,
        memberId,
        pins: pins.map(({ id, revision, digest, localBackend }) => ({ id, revision, digest, ...(localBackend && { localBackend }) })),
      });
    },
    async registerRelease({ organizationId, memberId, provider, release }) {
      cached.set(keyOf(organizationId, memberId, provider), release);
      await client.register({ organizationId, memberId, provider, release });
    },
    routeFor({ organizationId, memberId, consumer, provider, permissions, allowSelf = false }) {
      return {
        providerId: provider.id,
        async connect(requested, signal) {
          if (requested.id !== provider.id || requested.revision !== provider.revision || requested.digest !== provider.digest) {
            throw new Error("Local backend pin mismatch.");
          }
          await ensureEnabled(organizationId, memberId, provider, signal);
          const channel = new MessageChannel();
          let handle: DesktopLocalBackendPortHandle | undefined;
          const shutdown = () => {
            handle?.close();
            channel.port2.close();
          };
          handle = client.connect(
            { organizationId, memberId, consumer, provider, permissions: [...permissions], allowSelf },
            data => {
              try { channel.port2.postMessage(data); } catch { shutdown(); }
            },
            shutdown,
          );
          channel.port2.onmessage = event => {
            try { handle?.postMessage(event.data); } catch { shutdown(); }
          };
          channel.port2.onmessageerror = shutdown;
          channel.port2.addEventListener("close", shutdown);
          signal.addEventListener("abort", shutdown, { once: true });
          return channel.port1;
        },
      };
    },
  };
}
