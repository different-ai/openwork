import * as React from "react";
import * as JSX from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as modules from "@openwork/ui/modules";
import {
  CHANNEL_FRAME_TYPE, extensionCatalog, extensionInvocation, extensionSnapshot, sha256, verifyExtensionRelease,
  type ExtensionCatalog, type ExtensionPin,
} from "@openwork/types/extensions";
import { z } from "zod";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";
import type { DenClient } from "@/app/lib/den";
import { createExtensionHolds } from "./extension-holds";
import { servicePeers } from "./extension-services";
import type { LocalPreview } from "./local-preview";
import { invokeLocalBackend, type LocalBackend } from "./local-backend";
import type { LocalBackendHost } from "./desktop-local-backends";
import { workspaceHooks } from "./workspace-hooks";
import { mediaAccess } from "./media-access";
import { savedConsent } from "./media-memory";
import { systemAccess } from "./system-access";

const path = "/v1/org/extensions";
const peers = Object.freeze({ react: React, "react/jsx-runtime": JSX, "react-dom": ReactDOM, "@openwork/ui/modules": modules });
const object = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
const contributions = z.strictObject({
  features: z.custom<modules.ClientFeatures>(object),
  exports: z.custom<modules.ClientExports>(object).optional(),
});
type Call = (operation: string, input: unknown, options?: { signal?: AbortSignal; request?: string }) => Promise<unknown>;
type Activate = (host: typeof peers, call: Call) => Promise<unknown>;
type Client = Pick<DenClient, "requestOrganization">;
type Member = Omit<ExtensionCatalog, "installations">;
type Check = () => boolean;
export type Installations = {
  digest: string;
  pins: ExtensionPin[];
  models: ExtensionPin[];
  staged: boolean;
};
const unavailable = () => new Error("This extension is unavailable. Reload OpenWork or contact your administrator.");
const location = (pin: ExtensionPin) => `${path}/${pin.id}/${pin.revision}/${pin.digest}`;
export const matching = (a: ExtensionPin, b: ExtensionPin) => a.id === b.id && a.version === b.version
  && a.digest === b.digest && a.revision === b.revision && a.name === b.name && a.client === b.client
  && Boolean(a.localBackend) === Boolean(b.localBackend)
  && a.actions.length === b.actions.length && a.actions.every((value, i) => value === b.actions[i]);

function check(current: Check, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!current()) throw unavailable();
}

async function activateBundle(code: string, call: Call, current: Check, signal: AbortSignal, host: typeof peers) {
  check(current, signal);
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const loaded: unknown = await import(url);
    check(current, signal);
    const { default: activate } = z.object({ default: z.custom<Activate>(value => typeof value === "function") }).parse(loaded);
    const result = await activate(host, call);
    check(current, signal);
    const ui = contributions.parse(result);
    return ui.exports && Object.keys(ui.exports).length ? ui : { features: ui.features };
  } finally {
    URL.revokeObjectURL(url);
  }
}

type PreviewFor = (scope: Member & { consumer: Pick<ExtensionPin, "id" | "revision" | "digest">; signal: AbortSignal }) => LocalPreview | undefined;
type BackendFor = (scope: Member & { consumer: Pick<ExtensionPin, "id" | "revision" | "digest">; signal: AbortSignal }) => readonly LocalBackend[];

export function extensionSession(
  client: Client,
  organizationId: string,
  userId: string,
  holds = createExtensionHolds(),
  previewFor?: PreviewFor,
  backendFor?: BackendFor,
  localHost?: LocalBackendHost,
) {
  const pins = new Map<string, ExtensionPin[]>();
  const providers = new Map<string, ExtensionPin[]>();
  const revisions = new Map<string, Map<string, number>>();
  return (memberId: string) => {
    const dependencies = new Map<string, Set<string>>();
    let generation = 0;
    const sameMember = (value: Member) => value.organizationId === organizationId && value.userId === userId && value.memberId === memberId;
    const active = (pin: ExtensionPin) => pins.get(memberId)?.some(item => matching(item, pin)) === true;

    async function behavior(target: ExtensionPin, signal: AbortSignal): Promise<PersistentModel[] | undefined> {
      const release = await read(target, signal);
      if (!release) return;
      const pin = [target.id, target.revision, target.digest].join(":");
      const identity = [organizationId, memberId, pin];
      if (release.variants?.[0]?.behavior === "openai.responses.persistent") {
        const hash = await sha256(identity.join(":"));
        const label = release.behaviors?.[0]?.label;
        return [{ pin, variant: "ow_persist_" + hash.slice(0, 24), ...(label ? { label } : {}) }];
      }
      if (!release.behaviors?.length) return [];
      return Promise.all(release.behaviors.map(async ({ id, label, description }) => {
        const hash = await sha256([...identity, id].join(":"));
        return { pin, variant: "ow_behavior_" + hash.slice(0, 24), behaviorId: id, label, description };
      }));
    }

    async function discover(current: Check, signal: AbortSignal): Promise<Installations> {
      check(current, signal);
      const attempt = ++generation;
      const response = await client.requestOrganization(organizationId, path, { signal });
      if (!response.ok) throw unavailable();
      const catalog = extensionCatalog.parse(await response.json());
      check(current, signal);
      if (!sameMember(catalog)) throw unavailable();
      const approved = catalog.installations.filter(pin => pin.client && pin.actions.every(action => action.startsWith("rpc-" + pin.id + ".")));
      const selected = (pins.get(memberId) ?? approved).filter(pin => approved.some(item => matching(item, pin)))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const digest = await sha256(JSON.stringify(selected));
      check(current, signal);
      if (attempt !== generation) throw unavailable();
      pins.set(memberId, selected);
      const retained = (providers.get(memberId) ?? catalog.installations)
        .filter(pin => catalog.installations.some(item => matching(item, pin)));
      providers.set(memberId, retained);
      if (localHost) void localHost.syncSession({ organizationId, userId, memberId, pins: retained }).catch(() => {});
      const updated = catalog.installations.some(item => !retained.some(pin => pin.id === item.id)
        && selected.some(pin => dependencies.get(pin.id)?.has(item.id)));
      const latest = revisions.get(memberId) ?? new Map<string, number>();
      revisions.set(memberId, latest);
      for (const pin of catalog.installations) latest.set(pin.id, Math.max(latest.get(pin.id) ?? 0, pin.revision));
      const models = catalog.installations.filter(pin => !pin.client && !pin.actions.length && pin.revision === latest.get(pin.id));
      return { digest, pins: selected, models, staged: updated || approved.length !== selected.length };
    }

    async function read(pin: ExtensionPin, signal: AbortSignal) {
      const response = await client.requestOrganization(organizationId, location(pin), { signal }, 30_000).catch(() => null);
      signal.throwIfAborted();
      if (!response || response.status === 408 || response.status === 429 || response.status >= 500) return;
      if (!response.ok) throw unavailable();
      const snapshot = extensionSnapshot.parse(await response.json());
      if (!sameMember(snapshot) || !matching(pin, snapshot.pin)) throw unavailable();
      const release = await verifyExtensionRelease(snapshot.release, pin.digest);
      if (Boolean(release.client) !== pin.client || release.id !== pin.id || release.name !== pin.name || release.version !== pin.version ||
          (!release.backend && pin.actions.length)) throw unavailable();
      return release;
    }

    function bind(pin: ExtensionPin, granted: Check, withdraw: () => void) {
      const lifetime = new AbortController();
      const current = () => !lifetime.signal.aborted && granted() && active(pin);
      let started = false;
      let ownLocalRoute: LocalBackend | undefined;
      let ownActionNames = new Map<string, string>();
      async function activate() {
        const { signal } = lifetime;
        check(current, signal);
        const release = await read(pin, signal).catch(() => { throw unavailable(); });
        check(current, signal);
        if (!release) return;
        if (!release.client || started) throw unavailable();
        started = true;
        const consumerRef = { id: pin.id, revision: pin.revision, digest: pin.digest };
        if (release.backend?.local && localHost) {
          await localHost.registerRelease({ organizationId, memberId, provider: consumerRef, release }).catch(() => {});
          check(current, signal);
          const declared = Array.isArray(release.backend.descriptor.functions) ? release.backend.descriptor.functions : [];
          ownActionNames = new Map(declared
            .filter((fn): fn is { name: string } => typeof fn === "object" && fn !== null && typeof fn.name === "string")
            .map(fn => {
              const kebab = fn.name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
              return [`rpc-${pin.id}.${kebab}@1`, fn.name];
            }));
          ownLocalRoute = localHost.routeFor({
            organizationId,
            memberId,
            consumer: consumerRef,
            provider: consumerRef,
            permissions: [],
            allowSelf: true,
          });
        }
        if (release.servicePermissions) dependencies.set(pin.id, new Set(release.servicePermissions.map(key => key.split(".")[1])));
        const send = async (body: string, request: AbortSignal, path: string) => {
          check(current, signal);
          const response = await client.requestOrganization(organizationId, location(pin) + path, {
            method: "POST", headers: { "Content-Type": "application/json" }, body,
            signal: AbortSignal.any([signal, request]),
          }, 40_000);
          check(current, signal);
          return response;
        };
        const localPreview = release.servicePermissions?.some(key => key.endsWith(".preview.watch"))
          ? previewFor?.({ organizationId, userId, memberId, consumer: consumerRef, signal })
          : undefined;
        const discoveredLocalBackends: LocalBackend[] = [];
        if (release.servicePermissions?.length && localHost) {
          const referenced = [...new Set(release.servicePermissions.map(key => key.split(".")[1]))];
          for (const providerId of referenced) {
            const providerPin = providers.get(memberId)?.find(item => item.id === providerId && item.localBackend === true);
            if (!providerPin) continue;
            const providerRelease = await read(providerPin, signal).catch(() => undefined);
            check(current, signal);
            if (!providerRelease?.backend?.local) continue;
            const providerRef = { id: providerPin.id, revision: providerPin.revision, digest: providerPin.digest };
            await localHost.registerRelease({ organizationId, memberId, provider: providerRef, release: providerRelease }).catch(() => {});
            check(current, signal);
            discoveredLocalBackends.push(localHost.routeFor({
              organizationId,
              memberId,
              consumer: consumerRef,
              provider: providerRef,
              permissions: release.servicePermissions,
            }));
          }
        }
        const suppliedLocalBackends = release.servicePermissions?.length
          ? backendFor?.({ organizationId, userId, memberId, consumer: consumerRef, signal }) ?? []
          : [];
        const localBackends = [...suppliedLocalBackends, ...discoveredLocalBackends.filter(
          item => !suppliedLocalBackends.some(existing => existing.providerId === item.providerId),
        )];
        const host = Object.freeze({
          ...peers,
          ...(release.media && { "openwork:media": mediaAccess(pin.name, release.media, current, signal, undefined, savedConsent(organizationId, memberId, pin.id, pin.digest)) }),
          ...(release.systemPermissions && { "openwork:permissions": systemAccess(pin.name, release.systemPermissions, current, signal) }),
          ...(release.workspacePermissions && { "openwork:workspace": workspaceHooks({
            memberId, permissions: release.workspacePermissions, current, send,
          }) }),
          ...(release.servicePermissions && servicePeers({
            memberId, permissions: release.servicePermissions, signal, send,
            ...(localPreview && { localPreview }),
            ...(localBackends.length && { localBackends }),
            frames: async (query, request) => {
              check(current, signal);
              const response = await client.requestOrganization(organizationId, location(pin) + "/frames?" + query, {
                headers: { Accept: CHANNEL_FRAME_TYPE }, signal: request,
              }, 40_000);
              check(current, signal);
              return response;
            },
            resolve: id => current() ? providers.get(memberId)?.find(item => item.id === id) : undefined,
          })),
        });
        return activateBundle(release.client.code, call, current, signal, host);
      }

      async function call(action: string, input: unknown = {}, options?: { signal?: AbortSignal; request?: string }) {
        const signal = options?.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
        check(current, signal);
        if (!pin.actions.includes(action)) throw unavailable();
        const request = options?.request ?? crypto.randomUUID();
        const parsed = extensionInvocation.parse({ action, input, request });
        if (ownLocalRoute) {
          const fnName = ownActionNames.get(action);
          if (!fnName) throw unavailable();
          return invokeLocalBackend(
            ownLocalRoute,
            { id: pin.id, revision: pin.revision, digest: pin.digest },
            fnName,
            parsed.input,
            parsed.request,
            signal,
            current,
          );
        }
        const body = JSON.stringify(parsed);
        const response = await client.requestOrganization(organizationId, location(pin) + "/call", {
          method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
        }, 35_000).catch(() => null);
        check(current, signal);
        const payload: unknown = await response?.json().catch(() => null);
        check(current, signal);
        if (response?.ok && payload && typeof payload === "object" && "result" in payload) return payload.result;
        if (response?.status === 409 && payload && typeof payload === "object" && "error" in payload &&
            payload.error === "request_already_reserved") {
          throw new Error("This request may have already made a change. Check the result before trying again.");
        }
        if (response && [401, 403, 404, 409, 410].includes(response.status)) {
          generation++;
          pins.set(memberId, (pins.get(memberId) ?? []).filter(item => !matching(item, pin)));
          lifetime.abort();
          withdraw();
          throw unavailable();
        }
        if (response?.status === 400 || response?.status === 413) throw new Error("Check the values and size of your request.");
        throw new Error("The service couldn’t confirm the result. Keep this page open and check for changes before trying again.");
      }

      return { activate, current, call, started: () => started, dispose: () => lifetime.abort() };
    }

    return { organizationId, discover, bind, behavior, holds };
  };
}

export type ExtensionConnection = ReturnType<ReturnType<typeof extensionSession>>;
