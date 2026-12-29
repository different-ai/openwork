import * as React from "react";
import * as JSX from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as modules from "@openwork/ui/modules";
import {
  extensionCatalog, extensionInvocation, extensionSnapshot, sha256, verifyExtensionRelease,
  type ExtensionCatalog, type ExtensionPin,
} from "@openwork/types/extensions";
import { z } from "zod";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";
import type { DenClient } from "@/app/lib/den";
import type { ReviewedApps } from "./reviewed";
import { workspaceHooks } from "./workspace-hooks";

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
  persistent?: PersistentModel;
  behaviors?: PersistentModel[];
  pendingBehavior?: true;
};
type Behavior = { target: ExtensionPin; choices?: PersistentModel[] };
const unavailable = () => new Error("This extension is unavailable. Reload OpenWork or contact your administrator.");
const location = (pin: ExtensionPin) => `${path}/${pin.id}/${pin.revision}/${pin.digest}`;
const matching = (a: ExtensionPin, b: ExtensionPin) => a.id === b.id && a.version === b.version
  && a.digest === b.digest && a.revision === b.revision && a.name === b.name && a.client === b.client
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

export function extensionSession(client: Client, organizationId: string, userId: string) {
  const pins = new Map<string, ExtensionPin[]>();
  const behaviors = new Map<string, Behavior[]>();
  return (memberId: string) => {
    const sameMember = (value: Member) => value.organizationId === organizationId && value.userId === userId && value.memberId === memberId;
    const active = (pin: ExtensionPin) => pins.get(memberId)?.some(item => matching(item, pin)) === true;

    async function behavior(entry: Behavior, signal: AbortSignal): Promise<Behavior | null> {
      if (entry.choices) return entry;
      const { target } = entry;
      const release = await read(target, signal);
      if (!release) return entry;
      const pin = [target.id, target.revision, target.digest].join(":");
      const identity = [organizationId, memberId, pin];
      if (release.variants?.[0]?.behavior === "openai.responses.persistent") {
        const hash = await sha256(identity.join(":"));
        const label = release.behaviors?.[0]?.label;
        return { target, choices: [{ pin, variant: "ow_persist_" + hash.slice(0, 24), ...(label ? { label } : {}) }] };
      }
      if (!release.behaviors?.length) return null;
      const choices = await Promise.all(release.behaviors.map(async ({ id, label, description }) => {
        const hash = await sha256([...identity, id].join(":"));
        return { pin, variant: "ow_behavior_" + hash.slice(0, 24), behaviorId: id, label, description };
      }));
      return { target, choices };
    }

    async function discover(current: Check, signal: AbortSignal): Promise<Installations> {
      check(current, signal);
      const response = await client.requestOrganization(organizationId, path, { signal });
      if (!response.ok) throw unavailable();
      const catalog = extensionCatalog.parse(await response.json());
      check(current, signal);
      if (!sameMember(catalog)) throw unavailable();
      const approved = catalog.installations.filter(pin => pin.client && pin.actions.every(action => action.startsWith("rpc-" + pin.id + ".")));
      const selected = (pins.get(memberId) ?? approved).filter(pin => approved.some(item => matching(item, pin)))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const candidates = catalog.installations.filter(pin => !pin.client && pin.actions.length === 0);
      const pinned = behaviors.get(memberId) ?? candidates.map(target => ({ target }));
      const retained = pinned.filter(({ target }) => candidates.some(pin => matching(target, pin)));
      const [digest, snapshots] = await Promise.all([
        sha256(JSON.stringify(selected)),
        Promise.all(retained.map(entry => behavior(entry, signal).catch(() => null))),
      ]);
      check(current, signal);
      pins.set(memberId, selected);
      const entries = snapshots.filter(entry => entry !== null);
      behaviors.set(memberId, entries);
      const result: Installations = { digest, pins: selected };
      const choices = entries.flatMap(entry => entry.choices ?? []);
      const persistent = choices.filter(item => !item.behaviorId);
      if (persistent.length === 1) result.persistent = persistent[0];
      const generic = choices.filter(item => item.behaviorId);
      if (generic.length) result.behaviors = generic;
      if (entries.some(entry => !entry.choices)) result.pendingBehavior = true;
      return result;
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

    async function load(pin: ExtensionPin, call: Call, current: Check, signal: AbortSignal) {
      check(current, signal);
      const release = await read(pin, signal);
      if (!release?.client) throw unavailable();
      const host = release.workspacePermissions ? Object.freeze({ ...peers, "openwork:workspace": workspaceHooks({
        memberId, permissions: release.workspacePermissions, current: () => !signal.aborted && current(),
        send: async (body, request, path) => {
          check(current, signal);
          const response = await client.requestOrganization(organizationId, location(pin) + path, {
            method: "POST", headers: { "Content-Type": "application/json" }, body,
            signal: AbortSignal.any([signal, request]),
          }, 40_000);
          check(current, signal);
          return response;
        },
      }) }) : peers;
      return activateBundle(release.client.code, call, current, signal, host);
    }

    function bind({ digest, pins: selected }: Installations, granted: Check, withdraw: () => void) {
      const current = () => granted() && selected.every(active);
      const app: modules.ClientApp = {
        id: "organization", name: "OpenWork", version: "1.0.0",
        sources: selected.map(pin => ({
          id: pin.id, name: pin.name, version: pin.version, digest: pin.digest, permissions: [...pin.actions],
          entry: "client.mjs", files: ["client.mjs"], features: {},
        })),
      };
      const release: modules.Release = { organizationId, digest, apps: [app] };
      const services = Object.fromEntries(selected.map(pin => [pin.id, [...pin.actions]]));
      const activate: ReviewedApps = async (id, invoke, signal = new AbortController().signal) => {
        if (!selected.length || id !== app.id || !invoke) throw unavailable();
        const sources = await Promise.all(app.sources.map(async (source, index) => {
          const pin = selected[index];
          const lifetime = new AbortController();
          try {
            const ui = await load(pin, (action, input, options) => {
              const request = options?.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal;
              return invoke(pin.id, action, input, request, options?.request);
            }, current, signal);
            return { ...source, ...ui };
          } catch {
            lifetime.abort();
            check(current, signal);
            return { ...source, permissions: [], failed: true };
          }
        }));
        check(current, signal);
        if (sources.every(source => source.failed)) throw unavailable();
        return { organizationId, apps: [{ ...app, sources }] };
      };
      activate.rpc = true;

      async function call(source: string, action: string, input: unknown, signal: AbortSignal, request: string) {
        check(current, signal);
        const pin = selected.find(pin => pin.id === source);
        if (!pin?.actions.includes(action)) throw unavailable();
        const body = JSON.stringify(extensionInvocation.parse({ action, input, request }));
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
          pins.set(memberId, selected.filter(item => item !== pin));
          withdraw();
          throw unavailable();
        }
        if (response?.status === 400 || response?.status === 413) throw new Error("Check the values and size of your request.");
        throw new Error("The service couldn’t confirm the result. Keep this page open and check for changes before trying again.");
      }

      return { release, services, activate, current, call };
    }

    return { discover, bind };
  };
}

export type ExtensionConnection = ReturnType<ReturnType<typeof extensionSession>>;
