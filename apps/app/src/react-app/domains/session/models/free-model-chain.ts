import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";
import { create } from "zustand";
import { AUTO_PROVIDER_ID, FREE_MODELS_BEST_FIRST, KEYLESS_PROVIDER_ID } from "@/app/constants";
import { autoAccessWall, desktopFreeAccessStatusSchema, type AutoAccessWall, type DesktopFreeAccessStatus } from "@/app/lib/inference-access";
import type { ModelRef } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { providerListQueryKey } from "@/react-app/infra/provider-list-query";
import { modelRefKey } from "@/react-app/kernel/model-ref-key";
import { isImageAttachment } from "../surface/composer/composer-chips";
import { getSessionModelSelection, useSessionModelStore } from "../surface/session-model-store";

const STARTER_ACCESS_QUERY = ["auto-access"];
const LIMIT_PAUSE_MS = 30 * 60_000;
const UNAVAILABLE_PAUSE_MS = 10 * 60_000;
const UNAVAILABLE_KINDS = ["rate-limited", "provider-unavailable", "provider-timeout", "provider-credentials", "provider-access-denied", "model-unavailable"];

export type FreeModel = (typeof FREE_MODELS_BEST_FIRST)[number];
type FreeModelFailure = { wall?: AutoAccessWall | null; kind?: string };
type FreeModelStop = { reason: "limit" | "unavailable"; since: number; until: number };
type FreeModelStops = Record<string, FreeModelStop>;
export type FreeModelNotice = { previous: FreeModel; options: FreeModel[]; blind?: FreeModel[]; reason: FreeModelStop["reason"]; onAnswer?: () => void };
export type StarterAccess = { status: DesktopFreeAccessStatus; checkedAt: number } | null;

export const useFreeModelChain = create<{ stops: FreeModelStops; notices: Record<string, FreeModelNotice | null> }>(() => ({ stops: {}, notices: {} }));

function setNotice(sessionId: string, notice: FreeModelNotice | null) {
  useFreeModelChain.setState((state) => ({ notices: { ...state.notices, [sessionId]: notice } }));
}

export function freeModelQuestionOpen(sessionId: string) {
  return Boolean(useFreeModelChain.getState().notices[sessionId]?.options.length);
}

export function answerFreeModel(sessionId: string, model: ModelRef | null) {
  const notice = useFreeModelChain.getState().notices[sessionId];
  if (!notice) return;
  if (model) {
    const selected = getSessionModelSelection(sessionId)?.model;
    if (!selected || modelRefKey(selected) !== modelRefKey(model)) {
      useSessionModelStore.getState().setModel(sessionId, { providerID: model.providerID, modelID: model.modelID }, null);
    }
    notice.onAnswer?.();
  }
  setNotice(sessionId, null);
}

function freeModel(model: ModelRef): FreeModel | undefined {
  return FREE_MODELS_BEST_FIRST.find((ranked) => modelRefKey(ranked) === modelRefKey(model));
}

export function freeModelStop(model: ModelRef, failure: FreeModelFailure, now = Date.now()): FreeModelStop | null {
  if (!freeModel(model)) return null;
  const { wall, kind = "" } = failure;
  if (wall?.state === "sync") return null;
  if (wall?.state === "limit" || (!wall && kind === "keyless-limit")) {
    const reset = Date.parse(wall?.resetsAt ?? "");
    return { reason: "limit", since: now, until: reset > now ? reset : now + LIMIT_PAUSE_MS };
  }
  return wall || UNAVAILABLE_KINDS.includes(kind) ? { reason: "unavailable", since: now, until: now + UNAVAILABLE_PAUSE_MS } : null;
}

export function stopFreeModel(stops: FreeModelStops, model: ModelRef, stop: FreeModelStop): FreeModelStops {
  const sharesLimit = stop.reason === "limit" && model.providerID === KEYLESS_PROVIDER_ID;
  const stopped = FREE_MODELS_BEST_FIRST.filter((ranked) => sharesLimit ? ranked.providerID === model.providerID : modelRefKey(ranked) === modelRefKey(model));
  return { ...stops, ...Object.fromEntries(stopped.map((ranked) => [modelRefKey(ranked), stop])) };
}

export function usableFreeModels(input: {
  offered: readonly (ModelRef & { disabled?: boolean })[];
  stops: FreeModelStops;
  starter: StarterAccess;
}, now = Date.now()): FreeModel[] {
  const { offered, stops, starter } = input;
  return FREE_MODELS_BEST_FIRST.filter((model) => {
    if (!offered.some((option) => !option.disabled && modelRefKey(option) === modelRefKey(model))) return false;
    const stop = stops[modelRefKey(model)];
    const stopped = Boolean(stop && stop.until > now);
    if (model.providerID !== AUTO_PROVIDER_ID || !starter) return !stopped;
    if (autoAccessWall(starter.status)) return false;
    return !stopped || (stop?.reason === "limit" && starter.checkedAt > stop.since);
  });
}

export function freeModelForNewChat(input: {
  configured: ModelRef | null;
  allowed: ModelRef | null;
  checking: boolean;
  offered: readonly (ModelRef & { disabled?: boolean })[];
  stops: FreeModelStops;
  starter: StarterAccess;
}, now = Date.now()): ModelRef | null {
  const { configured, allowed, checking, offered } = input;
  if (!offered.some((option) => option.providerID === KEYLESS_PROVIDER_ID)) return allowed;
  const onlyFree = offered.every((option) => option.disabled || [AUTO_PROVIDER_ID, KEYLESS_PROVIDER_ID, "opencode"].includes(option.providerID));
  if (configured ? !freeModel(configured) : !onlyFree) return allowed;
  const [best, ...others] = usableFreeModels(input, now);
  if (!best || (checking && (configured ?? best).providerID === AUTO_PROVIDER_ID)) return allowed;
  if (allowed && [best, ...others].some((model) => modelRefKey(model) === modelRefKey(allowed))) return allowed;
  return { providerID: best.providerID, modelID: best.modelID };
}

export function newChatFreeModelNotice(input: { configured: ModelRef | null; chosen: ModelRef | null; stops: FreeModelStops; starter: StarterAccess }): FreeModelNotice | null {
  const { configured, chosen, stops, starter } = input;
  const previous = configured ? freeModel(configured) : FREE_MODELS_BEST_FIRST[0];
  const next = chosen ? freeModel(chosen) : undefined;
  if (!previous || !next || previous === next) return null;
  const limited = previous.providerID === AUTO_PROVIDER_ID && starter ? starter.status.state === "exhausted" : stops[modelRefKey(previous)]?.reason === "limit";
  return { previous, options: [next], reason: limited ? "limit" : "unavailable" };
}

export function chatHasImages(messages: readonly UIMessage[]) {
  return messages.some((message) => message.parts.some((part) => part.type === "file" && isImageAttachment(part.filename ?? "", part.mediaType)));
}

function offeredModels(engine: string): (ModelRef & { seesImages: boolean })[] {
  const lists = getReactQueryClient().getQueriesData<ProviderListResponse>({ queryKey: providerListQueryKey({ baseUrl: engine }).slice(0, 2) });
  return lists.flatMap(([, list]) => list ? list.all.filter((provider) => list.connected.includes(provider.id))
    .flatMap((provider) => Object.entries(provider.models).map(([modelID, model]) => ({ providerID: provider.id, modelID, seesImages: model.capabilities?.input?.image === true }))) : []);
}

function starterAccess(): StarterAccess {
  const checks = getReactQueryClient().getQueryCache().findAll({ queryKey: STARTER_ACCESS_QUERY })
    .flatMap(({ state }) => {
      const status = desktopFreeAccessStatusSchema.safeParse(state.data);
      return status.success ? [{ status: status.data, checkedAt: state.dataUpdatedAt }] : [];
    });
  return checks.sort((a, b) => b.checkedAt - a.checkedAt)[0] ?? null;
}

export function askForFreeModel(input: { sessionId: string; engine: string; model: ModelRef; failure: FreeModelFailure; images: boolean; onAnswer: () => void }): boolean {
  const previous = freeModel(input.model);
  const stop = freeModelStop(input.model, input.failure);
  if (!previous || !stop) return false;
  const { stops: earlier } = useFreeModelChain.getState();
  const alreadyStopped = (earlier[modelRefKey(previous)]?.until ?? 0) > stop.since;
  const stops = stopFreeModel(earlier, previous, stop);
  useFreeModelChain.setState({ stops });
  if (previous.providerID === AUTO_PROVIDER_ID) void getReactQueryClient().invalidateQueries({ queryKey: STARTER_ACCESS_QUERY });
  const offered = offeredModels(input.engine);
  const usable = usableFreeModels({ offered, stops, starter: starterAccess() });
  const blind = input.images ? usable.filter((model) => !offered.some((option) => option.seesImages && modelRefKey(option) === modelRefKey(model))) : [];
  const options = [...usable.filter((model) => !blind.includes(model)), ...blind];
  const hadOthers = offered.some((option) => freeModel(option) && modelRefKey(option) !== modelRefKey(previous));
  if (options.length) setNotice(input.sessionId, { previous, options, blind, reason: stop.reason, onAnswer: input.onAnswer });
  else if (hadOthers && !alreadyStopped) setNotice(input.sessionId, { previous, options, reason: stop.reason });
  return options.length > 0;
}
