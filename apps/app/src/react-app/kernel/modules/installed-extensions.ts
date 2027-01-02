import * as React from "react";
import * as JSX from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as modules from "@openwork/ui/modules";
import {
  CHANNEL_FRAME_TYPE, extensionCatalog, extensionInvocation, extensionSessionAsk, extensionSessionCreate, extensionSessionFollowUp, extensionSessionRequest, extensionSessionResult, extensionSnapshot, sha256, verifyExtensionRelease,
  extensionGuideQuery, extensionGuideResponse, extensionSessionChannelOpen, matchingGuide,
  type ExtensionCatalog, type ExtensionPin, type MediaAccess,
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
import { beginPermissionPrompt, confirmChat, confirmSessionChannel } from "./media-consent";
import { savedConsent } from "./media-memory";
import { systemAccess } from "./system-access";

const path = "/v1/org/extensions";
const peers = Object.freeze({ react: React, "react/jsx-runtime": JSX, "react-dom": ReactDOM, "@openwork/ui/modules": modules });
const object = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
const contributions = z.strictObject({
  features: z.custom<modules.ClientFeatures>(object),
  exports: z.custom<modules.ClientExports>(object).optional(),
});
const channelTitle = z.string().min(1).max(200).regex(/^[^\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069\ud800-\udfff]+$/u)
  .refine(title => title.trim().length > 0);
const channelReadOptions = z.strictObject({ after: z.int().nonnegative().optional(), signal: z.instanceof(AbortSignal).optional() }).optional();
type Call = (operation: string, input: unknown, options?: { signal?: AbortSignal; request?: string }) => Promise<unknown>;
type Activate = (host: typeof peers, call: Call) => Promise<unknown>;
type Client = Pick<DenClient, "requestOrganization">;
type Member = Omit<ExtensionCatalog, "installations">;
type Check = () => boolean;
export type Installations = {
  pins: ExtensionPin[];
  models: ExtensionPin[];
};
type Events = { refresh?: () => void; settled?: () => void };
export class ExtensionAccessEnded extends Error {}
const unavailable = () => new Error("This extension is unavailable. Reload OpenWork or contact your administrator.");
const unconfirmed = () => new Error("OpenWork could not confirm your access. Check your connection and try again.");
const uncertain = () => new Error("The service couldn’t confirm the result. Keep this page open and check for changes before trying again.");
const outdated = () => new Error("This extension has an update. Update it, then try again.");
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
  return (memberId: string) => {
    const newest = new Map<string, ExtensionPin>();
    let approved: ExtensionPin[] = [];
    const sameMember = (value: Member) => value.organizationId === organizationId && value.userId === userId && value.memberId === memberId;
    const active = (pin: ExtensionPin) => approved.some(item => matching(item, pin));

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
      const response = await client.requestOrganization(organizationId, path, { signal });
      if ([401, 403, 404].includes(response.status)) throw new ExtensionAccessEnded();
      if (!response.ok) throw unavailable();
      const catalog = extensionCatalog.parse(await response.json());
      check(current, signal);
      if (!sameMember(catalog)) throw new ExtensionAccessEnded();
      const installations = catalog.installations.map(pin => {
        const known = newest.get(pin.id);
        return known && known.revision > pin.revision ? known : pin;
      });
      const pins = installations.filter(pin => pin.client && pin.actions.every(action => action.startsWith("rpc-" + pin.id + ".")))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      approved = installations;
      for (const pin of installations) newest.set(pin.id, pin);
      return { pins, models: catalog.installations.filter(pin => !pin.client && !pin.actions.length && active(pin)) };
    }

    async function guide(args: unknown, current: Check) {
      const signal = AbortSignal.timeout(12_000);
      check(current, signal);
      const parsed = extensionGuideQuery.safeParse(args ?? {});
      if (!parsed.success) throw new Error("Use an extension ID and an optional section or digest from the guide list.");
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries(parsed.data)) if (value) query.set(name, value);
      const response = await client.requestOrganization(organizationId, path + "/guides" + (query.size ? "?" + query : ""), { signal });
      if (!response.ok) throw new Error("This guide is unavailable. List the assigned guides again.");
      const data = extensionGuideResponse.parse(await response.json());
      check(current, signal);
      if (!sameMember(data) || !matchingGuide(parsed.data, data, organizationId)) throw unavailable();
      return data.result;
    }

    async function read(pin: ExtensionPin, signal: AbortSignal) {
      const response = await client.requestOrganization(organizationId, location(pin), { signal }, 30_000).catch(() => null);
      signal.throwIfAborted();
      if (!response || [408, 409, 429].includes(response.status) || response.status >= 500) return;
      if (!response.ok) throw unavailable();
      const snapshot = extensionSnapshot.parse(await response.json());
      if (!sameMember(snapshot) || !matching(pin, snapshot.pin)) throw unavailable();
      const release = await verifyExtensionRelease(snapshot.release, pin.digest);
      if (Boolean(release.client) !== pin.client || release.id !== pin.id || release.name !== pin.name || release.version !== pin.version ||
          (!release.backend && pin.actions.length)) throw unavailable();
      return release;
    }

    function bind(pin: ExtensionPin, granted: Check, withdraw: () => void, { refresh, settled }: Events = {}) {
      const lifetime = new AbortController();
      const { signal } = lifetime;
      const current = () => !signal.aborted && granted() && active(pin);
      let release: Awaited<ReturnType<typeof read>>;
      let started = false;
      let sessions: ((navigate: (id: string, title: string) => void) => NonNullable<modules.PageProps["sessions"]>) | undefined;
      let pending = 0;

      function begin(request: AbortSignal) {
        request.throwIfAborted();
        if (!granted()) throw unconfirmed();
        if (!active(pin)) throw outdated();
      }

      function finish(request: AbortSignal) {
        request.throwIfAborted();
        if (!granted()) throw uncertain();
      }

      function occupy() {
        pending++;
        return () => { if (!--pending) settled?.(); };
      }

      async function track<T>(work: () => Promise<T>) {
        const free = occupy();
        try { return await work(); }
        finally { free(); }
      }

      function capture(media: MediaAccess): MediaAccess {
        return Object.freeze({ ...media, request: (source, options) => track(async () => {
          const result = await media.request(source, options);
          if (result.ok) result.signal.addEventListener("abort", occupy(), { once: true });
          return result;
        }) } satisfies MediaAccess);
      }

      async function download() {
        check(current, signal);
        release ??= await read(pin, signal).catch(() => { throw unavailable(); });
        check(current, signal);
        return !!release;
      }

      async function activate() {
        if (!await download() || !release) return;
        if (!release.client || started) throw unavailable();
        started = true;
        const post = async (body: string, request: AbortSignal, path: string, timeoutMs = 40_000) => {
          begin(signal);
          const response = await client.requestOrganization(organizationId, location(pin) + path, {
            method: "POST", headers: { "Content-Type": "application/json" }, body,
            signal: AbortSignal.any([signal, request]),
          }, timeoutMs);
          finish(signal);
          return response;
        };
        const send = (body: string, request: AbortSignal, path: string) => track(async () => {
          const response = await post(body, request, path);
          if (response.status === 409) refresh?.();
          return response;
        });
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
              if (code === "revision_conflict") {
                refresh?.();
                return outdated();
              }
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
              case "channelOpen": return new Error("Couldn’t open messaging between these chats. Try again.");
              case "channelRead": return new Error("Couldn’t load messages between these chats. Try again.");
              case "channelStop": return new Error("Couldn’t stop messaging between these chats. Try again.");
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
            effectiveSignal.throwIfAborted();
            const parsed = extensionSessionRequest.parse(input);
            const response = await post(JSON.stringify(parsed), effectiveSignal, "/sessions", 50_000);
            effectiveSignal.throwIfAborted();
            if (!response.ok) throw await sessionError(parsed.op, response);
            const result = extensionSessionResult.parse(await response.json());
            finish(effectiveSignal);
            return result;
          };
          const listComputers = async (requestSignal?: AbortSignal) => {
            const effective = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
            begin(effective);
            const result = await requestChat({ op: "computers", memberId }, requestSignal);
            if (result.op !== "computers") throw unavailable();
            return result.computers;
          };
          sessions = navigate => ({
            storageKey,
            supportsFinalText: true,
            channels: {
              open: input => track(async () => {
                begin(signal);
                const channel = extensionSessionChannelOpen.parse(input);
                const request = { op: "channelOpen", memberId, ...channel } as const;
                const preview = await requestChat(request);
                begin(signal);
                if (preview.op !== "channelOpen" || preview.titles.length !== channel.participants.length ||
                    preview.titles.some(title => !channelTitle.safeParse(title).success)) throw unavailable();
                if (preview.approved) return { id: preview.id, stopped: preview.stopped };
                if (preview.stopped) throw unavailable();

                const closePrompt = beginPermissionPrompt();
                if (!closePrompt) throw new Error("Finish the current permission request first.");
                try {
                  const participants = channel.participants.map(({ name, description }, i) => ({ name, description, title: preview.titles[i] }));
                  const allowed = await confirmSessionChannel(pin.name, purpose, participants, signal);
                  begin(signal);
                  if (!allowed) throw new Error("Chat messaging cancelled.");
                  const result = await requestChat({ ...request, confirm: true });
                  begin(signal);
                  if (result.op !== "channelOpen" || result.id !== preview.id || !result.approved ||
                      result.titles.length !== channel.participants.length ||
                      result.titles.some(title => !channelTitle.safeParse(title).success)) throw unavailable();
                  return { id: result.id, stopped: result.stopped };
                } finally { closePrompt(); }
              }),
              async read(id, options) {
                const { after = 0, signal: requestSignal } = channelReadOptions.parse(options) ?? {};
                const effective = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
                begin(effective);
                const result = await requestChat({ op: "channelRead", memberId, id, after }, requestSignal);
                begin(effective);
                if (result.op !== "channelRead" || result.id !== id) throw unavailable();
                const { stopped, messages, more } = result;
                if (messages[0] ? messages[0].sequence <= after : more) throw unavailable();
                return { id, stopped, messages, more };
              },
              stop: id => track(async () => {
                begin(signal);
                const result = await requestChat({ op: "channelStop", memberId, id });
                begin(signal);
                if (result.op !== "channelStop") throw unavailable();
                return { stopped: result.stopped };
              }),
            },
            create: input => track(async () => {
              begin(signal);
              const chat = extensionSessionCreate.parse({ ...input, requestId: input.requestId ?? crypto.randomUUID() });
              if (document.hidden) throw new Error("Open OpenWork to start a chat.");
              let computerLabel: string | undefined;
              if (chat.computerId) {
                const listed = await listComputers().catch(() => null);
                computerLabel = listed?.find(item => item.id === chat.computerId)?.label ?? "Selected computer";
              }
              const closePrompt = beginPermissionPrompt();
              if (!closePrompt) throw new Error("Finish the current permission request first.");
              try {
                if (!await confirmChat(pin.name, purpose, { title: chat.title, prompt: chat.prompt, computerLabel }, signal)) {
                  throw new Error("Chat cancelled.");
                }
              } finally { closePrompt(); }
              const result = await requestChat({ op: "create", memberId, ...chat });
              if (result.op !== "create") throw unavailable();
              return { ref: result.ref };
            }),
            async find(requestId, options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              begin(effective);
              const result = await requestChat({ op: "find", memberId, requestId }, options?.signal);
              if (result.op !== "find") throw unavailable();
              return result.ref ? { ref: result.ref } : null;
            },
            async open(ref) {
              const result = await requestChat({ op: "open", memberId, ref });
              if (result.op !== "open") throw unavailable();
              navigate(result.sessionId, result.title);
            },
            send: (ref, input) => track(async () => {
              begin(signal);
              const followUp = extensionSessionFollowUp.parse({ ...input, requestId: input.requestId ?? crypto.randomUUID() });
              if (followUp.channelId && followUp.delivery === "steer") throw new Error("A message in these chats cannot steer a running reply.");
              const result = await requestChat({ op: "send", memberId, ref, ...followUp });
              if (result.op !== "send") throw unavailable();
              if (followUp.channelId) {
                begin(signal);
                const receipt = result.queued
                  ? result.position !== undefined && result.alreadyPresent === undefined
                  : result.alreadyPresent !== undefined && result.position === undefined;
                if (result.ref !== ref || result.steered || !receipt) throw unavailable();
              }
              return {
                ...(result.alreadyPresent !== undefined ? { alreadyPresent: result.alreadyPresent } : {}),
                ...(result.queued ? { queued: true as const, ...(result.position !== undefined ? { position: result.position } : {}) } : {}),
                ...(result.steered ? { steered: true as const } : {}),
              };
            }),
            stop: ref => track(async () => {
              begin(signal);
              const result = await requestChat({ op: "stop", memberId, ref });
              if (result.op !== "stop") throw unavailable();
              return { stopped: result.stopped };
            }),
            async get(ref, options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              begin(effective);
              const result = await requestChat({ op: "get", memberId, ref, ...(options?.includeFinalText ? { includeFinalText: true } : {}) }, options?.signal);
              if (result.op !== "get" || !("state" in result)) throw unavailable();
              return result.state;
            },
            async computers(options) {
              return listComputers(options?.signal);
            },
            async agents(options) {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              begin(effective);
              const result = await requestChat({ op: "agents", memberId }, options?.signal);
              if (result.op !== "agents") throw unavailable();
              return result.agents;
            },
            ask: (agentId, input, options) => track(async () => {
              const effective = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
              begin(effective);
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
            }),
            subscribe(ref, onState, options) {
              const sub = new AbortController();
              const combined = AbortSignal.any([signal, sub.signal]);
              const reportError = async (err: unknown) => {
                if (combined.aborted) return;
                try {
                  await options?.onError?.(err instanceof Error ? err : new Error("Couldn’t watch this chat."));
                } catch {}
              };
              void (async () => {
                let lastVersion: string | undefined;
                let failures = 0;
                while (!combined.aborted && active(pin)) {
                  try {
                    const result = await requestChat({
                      op: "get", memberId, ref, ...(options?.includeFinalText ? { includeFinalText: true } : {}),
                      ...(lastVersion ? { afterVersion: lastVersion, waitMs: 20_000 } : {}),
                    }, sub.signal);
                    if (combined.aborted) break;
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
                    if (combined.aborted || !active(pin)) break;
                    lastVersion = undefined;
                    void reportError(err);
                    if (err instanceof Error && (err.message.includes("Check your extension") || err.message.includes("unavailable"))) break;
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
                if (!active(pin)) void reportError(outdated());
              })();
              return () => sub.abort();
            },
          });
        }
        const host = Object.freeze({
          ...peers,
          "openwork:lifetime": signal,
          ...(release.media && { "openwork:media": capture(mediaAccess(pin.name, release.media, current, signal, undefined, savedConsent(organizationId, memberId, pin.id, pin.digest))) }),
          ...(release.systemPermissions && { "openwork:permissions": systemAccess(pin.name, release.systemPermissions, current, signal) }),
          ...(release.workspacePermissions && { "openwork:workspace": {
            ...workspaceHooks({
              memberId, permissions: release.workspacePermissions, current, send, source: { id: pin.id, name: pin.name, signal },
              superseded: () => !signal.aborted && granted() && !active(pin) && approved.some(item => item.id === pin.id),
            }),
            WorkspaceSharing,
            GuestReview,
          } }),
          ...(release.servicePermissions && servicePeers({
            memberId, permissions: release.servicePermissions, signal, send,
            frames: async (query, request) => {
              begin(signal);
              const response = await client.requestOrganization(organizationId, location(pin) + "/frames?" + query, {
                headers: { Accept: CHANNEL_FRAME_TYPE }, signal: request,
              }, 40_000);
              finish(signal);
              return response;
            },
            resolve: id => granted() ? approved.find(item => item.id === id) : undefined,
          })),
        });
        return activateBundle(release.client.code, call, current, signal, host);
      }

      const call: Call = (action, input = {}, options) => track(async () => {
        const signal = options?.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
        begin(signal);
        if (!pin.actions.includes(action)) throw unavailable();
        const request = options?.request ?? crypto.randomUUID();
        const body = JSON.stringify(extensionInvocation.parse({ action, input, request }));
        const response = await client.requestOrganization(organizationId, location(pin) + "/call", {
          method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
        }, 35_000).catch(() => null);
        finish(signal);
        const payload: unknown = await response?.json().catch(() => null);
        finish(signal);
        if (response?.ok && payload && typeof payload === "object" && "result" in payload) return payload.result;
        if (response?.status === 409 && payload && typeof payload === "object" && "error" in payload &&
            payload.error === "request_already_reserved") {
          throw new Error("This request may have already made a change. Check the result before trying again.");
        }
        if (response?.status === 409) {
          refresh?.();
          throw outdated();
        }
        if (response && [401, 403, 404, 410].includes(response.status)) {
          lifetime.abort();
          withdraw();
          throw unavailable();
        }
        if (response?.status === 400 || response?.status === 413) throw new Error("Check the values and size of your request.");
        throw uncertain();
      });

      return {
        signal, download, activate, current, call, get sessions() { return sessions; },
        busy: () => pending > 0, dispose: () => lifetime.abort(),
      };
    }

    return { organizationId, discover, bind, behavior, holds, guide };
  };
}

export type ExtensionConnection = ReturnType<ReturnType<typeof extensionSession>>;
