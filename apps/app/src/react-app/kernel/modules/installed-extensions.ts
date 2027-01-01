import * as React from "react";
import * as JSX from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as modules from "@openwork/ui/modules";
import {
  CHANNEL_FRAME_TYPE, extensionCatalog, extensionInvocation, extensionSessionAsk, extensionSessionCreate, extensionSessionFollowUp, extensionSessionRequest, extensionSessionResult, extensionSnapshot, sha256, verifyExtensionRelease,
  type ExtensionCatalog, type ExtensionPin,
} from "@openwork/types/extensions";
import { z } from "zod";
import type { PersistentModel } from "@openwork/types/den/remote-sessions";
import type { DenClient } from "@/app/lib/den";
import { createExtensionHolds } from "./extension-holds";
import { servicePeers } from "./extension-services";
import { workspaceHooks } from "./workspace-hooks";
import { WorkspaceSharing } from "./workspace-sharing";
import { GuestReview } from "./workspace-guest-review";
import { mediaAccess } from "./media-access";
import { beginPermissionPrompt, confirmChat } from "./media-consent";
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

export function extensionSession(client: Client, organizationId: string, userId: string, holds = createExtensionHolds()) {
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
      let sessions: ((navigate: (id: string, title: string) => void) => NonNullable<modules.PageProps["sessions"]>) | undefined;
      async function activate() {
        const { signal } = lifetime;
        check(current, signal);
        const release = await read(pin, signal).catch(() => { throw unavailable(); });
        check(current, signal);
        if (!release) return;
        if (!release.client || started) throw unavailable();
        started = true;
        if (release.servicePermissions) dependencies.set(pin.id, new Set(release.servicePermissions.map(key => key.split(".")[1])));
        const send = async (body: string, request: AbortSignal, path: string, timeoutMs = 40_000) => {
          check(current, signal);
          const response = await client.requestOrganization(organizationId, location(pin) + path, {
            method: "POST", headers: { "Content-Type": "application/json" }, body,
            signal: AbortSignal.any([signal, request]),
          }, timeoutMs);
          check(current, signal);
          return response;
        };
        const purpose = release.sessions;
        if (purpose) {
          const storageKey = await sha256(JSON.stringify([organizationId, memberId, pin.id]));
          check(current, signal);
          const sessionError = async (op: string, response: Response) => {
            const payload: unknown = await response.json().catch(() => null);
            const code = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
              ? payload.error
              : undefined;
            if ([401, 403, 404].includes(response.status)) {
              if (code === "computer_not_allowed") return new Error("This computer isn’t available for Cloud chats.");
              return new Error("Check your extension and Cloud chat access.");
            }
            if (response.status === 400) return new Error("Check the chat request and try again.");
            if (response.status === 409) {
              if (code === "computer_unavailable") return new Error("The selected computer is unavailable. Check that it’s online and try again.");
              if (code === "computer_conflict") return new Error("This chat is already linked to a different computer.");
              if (code === "chat_unavailable") return new Error("This chat could not be found in Cloud chats.");
              if (code === "agent_paused") return new Error("That agent is currently paused.");
              if (code === "agent_busy") return new Error("That agent is finishing another reply. Try again in a moment.");
              if (code === "agent_unavailable") return new Error("That agent is not available.");
              if (code === "chat_not_confirmed" && op === "send") {
                return new Error("Couldn’t confirm this follow-up. Check Cloud chats before resending.");
              }
            }
            switch (op) {
              case "create": return new Error("Couldn’t confirm this chat. Check Cloud chats before retrying.");
              case "send": return new Error("Couldn’t confirm this follow-up. Check Cloud chats before resending.");
              case "stop": return new Error("Couldn’t stop this chat. Try again.");
              case "computers": return new Error("Couldn’t load available computers. Try again.");
              case "agents": return new Error("Couldn’t load available agents. Try again.");
              case "ask": return new Error("Couldn’t reach that agent. Try again.");
              case "find":
              case "open": return new Error("Couldn’t open this chat. Try again.");
              default: return new Error("Couldn’t check chat status. Try again.");
            }
          };
          const requestChat = async (input: unknown, requestSignal?: AbortSignal) => {
            const effectiveSignal = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
            const parsed = extensionSessionRequest.parse(input);
            const response = await send(JSON.stringify(parsed), effectiveSignal, "/sessions", 50_000);
            if (!response.ok) throw await sessionError(parsed.op, response);
            const result = extensionSessionResult.parse(await response.json());
            check(current, effectiveSignal);
            return result;
          };
          const listComputers = async (requestSignal?: AbortSignal) => {
            const effective = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
            check(current, effective);
            const result = await requestChat({ op: "computers", memberId }, requestSignal);
            if (result.op !== "computers") throw unavailable();
            return result.computers;
          };
          sessions = navigate => ({
            storageKey,
            supportsFinalText: true,
            async create(input) {
              check(current, signal);
              const chat = extensionSessionCreate.parse({ ...input, requestId: input.requestId ?? crypto.randomUUID() });
              if (document.hidden) throw new Error("Open OpenWork to start a chat.");
              let computerLabel: string | undefined;
              if (chat.computerId) {
                const listed = await listComputers().catch(() => null);
                computerLabel = listed?.find(item => item.id === chat.computerId)?.label ?? "Selected computer";
              }
              const finish = beginPermissionPrompt();
              if (!finish) throw new Error("Finish the current permission request first.");
              try {
                if (!await confirmChat(pin.name, purpose, { title: chat.title, prompt: chat.prompt, computerLabel }, signal)) {
                  throw new Error("Chat cancelled.");
                }
              } finally { finish(); }
              const result = await requestChat({ op: "create", memberId, ...chat });
              if (result.op !== "create") throw unavailable();
              return { ref: result.ref };
            },
            async find(requestId, options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              check(current, effective);
              const result = await requestChat({ op: "find", memberId, requestId }, options?.signal);
              if (result.op !== "find") throw unavailable();
              return result.ref ? { ref: result.ref } : null;
            },
            async open(ref) {
              const result = await requestChat({ op: "open", memberId, ref });
              if (result.op !== "open") throw unavailable();
              navigate(result.sessionId, result.title);
            },
            async send(ref, input) {
              check(current, signal);
              const followUp = extensionSessionFollowUp.parse({ ...input, requestId: input.requestId ?? crypto.randomUUID() });
              const result = await requestChat({ op: "send", memberId, ref, ...followUp });
              if (result.op !== "send") throw unavailable();
              return {
                ...(result.alreadyPresent !== undefined ? { alreadyPresent: result.alreadyPresent } : {}),
                ...(result.queued ? { queued: true as const, ...(result.position !== undefined ? { position: result.position } : {}) } : {}),
                ...(result.steered ? { steered: true as const } : {}),
              };
            },
            async stop(ref) {
              check(current, signal);
              const result = await requestChat({ op: "stop", memberId, ref });
              if (result.op !== "stop") throw unavailable();
              return { stopped: result.stopped };
            },
            async get(ref, options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              check(current, effective);
              const result = await requestChat({ op: "get", memberId, ref, ...(options?.includeFinalText ? { includeFinalText: true } : {}) }, options?.signal);
              if (result.op !== "get" || !("state" in result)) throw unavailable();
              return result.state;
            },
            async computers(options) {
              return listComputers(options?.signal);
            },
            async agents(options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              check(current, effective);
              const result = await requestChat({ op: "agents", memberId }, options?.signal);
              if (result.op !== "agents") throw unavailable();
              return result.agents;
            },
            async ask(agentId, input, options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              check(current, effective);
              const askInput = extensionSessionAsk.parse({ ...input, requestId: input.requestId ?? crypto.randomUUID() });
              const result = await requestChat({ op: "ask", memberId, agentId, ...askInput }, options?.signal);
              if (result.op !== "ask") throw unavailable();
              return {
                agentId: result.agentId,
                agentName: result.agentName,
                turnId: result.turnId,
                status: result.status,
                reply: result.reply,
                error: result.error,
              };
            },
            subscribe(ref, onState, options) {
              const sub = new AbortController();
              const combined = AbortSignal.any([signal, sub.signal]);
              const reportError = async (err: unknown) => {
                if (combined.aborted || !current()) return;
                try {
                  await options?.onError?.(err instanceof Error ? err : new Error("Couldn’t watch this chat."));
                } catch {}
              };
              void (async () => {
                let lastVersion: string | undefined;
                let failures = 0;
                while (!combined.aborted && current()) {
                  try {
                    const result = await requestChat({
                      op: "get", memberId, ref, ...(options?.includeFinalText ? { includeFinalText: true } : {}),
                      ...(lastVersion ? { afterVersion: lastVersion, waitMs: 20_000 } : {}),
                    }, sub.signal);
                    if (combined.aborted || !current()) break;
                    if (result.op !== "get") throw unavailable();
                    failures = 0;
                    if ("unchanged" in result) {
                      lastVersion = result.version;
                      continue;
                    }
                    if (lastVersion === undefined || result.state.version !== lastVersion || result.state.changed) {
                      lastVersion = result.state.version;
                      try {
                        void Promise.resolve(onState(result.state)).catch(reportError);
                      } catch (err) {
                        void reportError(err);
                      }
                    }
                  } catch (err) {
                    if (combined.aborted || !current()) break;
                    lastVersion = undefined;
                    void reportError(err);
                    if (err instanceof Error && (err.message.includes("Check your extension") || err.message.includes("unavailable"))) break;
                    if (combined.aborted || !current()) break;
                    const delay = Math.min(10_000, 1000 * 2 ** Math.min(failures++, 4));
                    await new Promise<void>(resolve => {
                      const finish = () => {
                        clearTimeout(timer);
                        combined.removeEventListener("abort", finish);
                        resolve();
                      };
                      const timer = setTimeout(finish, delay);
                      combined.addEventListener("abort", finish, { once: true });
                    });
                  }
                }
              })();
              return () => sub.abort();
            },
          });
        }
        const host = Object.freeze({
          ...peers,
          ...(release.media && { "openwork:media": mediaAccess(pin.name, release.media, current, signal, undefined, savedConsent(organizationId, memberId, pin.id, pin.digest)) }),
          ...(release.systemPermissions && { "openwork:permissions": systemAccess(pin.name, release.systemPermissions, current, signal) }),
          ...(release.workspacePermissions && { "openwork:workspace": {
            ...workspaceHooks({
              memberId, permissions: release.workspacePermissions, current, send, source: { id: pin.id, name: pin.name, signal },
            }),
            WorkspaceSharing,
            GuestReview,
          } }),
          ...(release.servicePermissions && servicePeers({
            memberId, permissions: release.servicePermissions, signal, send,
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
          generation++;
          pins.set(memberId, (pins.get(memberId) ?? []).filter(item => !matching(item, pin)));
          lifetime.abort();
          withdraw();
          throw unavailable();
        }
        if (response?.status === 400 || response?.status === 413) throw new Error("Check the values and size of your request.");
        throw new Error("The service couldn’t confirm the result. Keep this page open and check for changes before trying again.");
      }

      return { activate, current, call, get sessions() { return sessions; }, started: () => started, dispose: () => lifetime.abort() };
    }

    return { organizationId, discover, bind, behavior, holds };
  };
}

export type ExtensionConnection = ReturnType<ReturnType<typeof extensionSession>>;
