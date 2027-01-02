import { useMemo, useSyncExternalStore } from "react";

import {
  DEFAULT_MODEL,
  MODEL_PREF_KEY,
} from "../../app/constants";
import type { ModelRef } from "../../app/types";
import {
  formatModelRef,
  parseModelRef,
} from "../../app/utils";
import { reservedEffort } from "../../app/lib/model-behavior";
import { normalizeModelBehaviorValue } from "../../app/lib/model-behavior";

export const storedDefaultModelChangedEvent = "openwork.defaultModelChanged";
export const workspaceDefaultModelChangedEvent = "openwork.workspaceDefaultModelChanged";

export type WorkspaceModelScope = { profileId: string; runtime: string; workspaceId: string; projectId?: string };
export type WorkspaceDefaultModel = { model: ModelRef; variant: string | null };

export function workspaceModelScope(input: {
  profileId: string | null;
  workspaceId: string;
  opencodeBaseUrl: string;
  localRuntime: boolean;
}): WorkspaceModelScope | null {
  if (!input.profileId?.trim() || !input.workspaceId.trim() || !input.opencodeBaseUrl.trim()) return null;
  try {
    const url = new URL(input.opencodeBaseUrl);
    const local = input.localRuntime && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return { profileId: input.profileId, workspaceId: input.workspaceId,
      runtime: `${local ? "desktop:" : url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/opencode2?$/, "")}` };
  } catch { return null; }
}

export function projectModelScope(scope: WorkspaceModelScope | null, projectId: string | null | undefined): WorkspaceModelScope | null {
  return scope && projectId ? { ...scope, projectId } : null;
}

export function workspaceDefaultModelKey(scope: WorkspaceModelScope | null): string | null {
  return scope?.profileId && scope.runtime && scope.workspaceId
    ? `openwork.workspaceDefaultModel.v1.${JSON.stringify([scope.profileId, scope.runtime, scope.workspaceId, ...(scope.projectId ? [scope.projectId] : [])])}` : null;
}

function readWorkspaceDefaultRaw(key: string | null) {
  try { return key && typeof window !== "undefined" ? window.localStorage.getItem(key) : null; } catch { return null; }
}

function parseWorkspaceDefault(raw: string | null): WorkspaceDefaultModel | null {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object" || !("model" in value)) return null;
    const model = parseStoredModel(value.model);
    if (!model?.providerID || !model.modelID) return null;
    const variant = "variant" in value && typeof value.variant === "string" ? normalizeModelBehaviorValue(value.variant) : null;
    return { model, variant };
  } catch { return null; }
}

export function readWorkspaceDefaultModel(scope: WorkspaceModelScope | null): WorkspaceDefaultModel | null {
  return parseWorkspaceDefault(readWorkspaceDefaultRaw(workspaceDefaultModelKey(scope)));
}

export function setWorkspaceDefaultModel(scope: WorkspaceModelScope | null, model: ModelRef, variant: string | null = null): boolean {
  return saveModelChoice(workspaceDefaultModelKey(scope), model, variant);
}

function lastUsedModelKey(scope: WorkspaceModelScope | null) {
  const key = workspaceDefaultModelKey(scope);
  return key && key + ".lastUsed";
}

export function rememberLastUsedModel(scope: WorkspaceModelScope | null, model: ModelRef, variant: string | null) {
  return saveModelChoice(lastUsedModelKey(scope), model, variant);
}

export function readLastUsedModel(scope: WorkspaceModelScope | null) {
  return parseWorkspaceDefault(readWorkspaceDefaultRaw(lastUsedModelKey(scope)));
}

function saveModelChoice(key: string | null, model: ModelRef, variant: string | null) {
  if (!key || !model.providerID || !model.modelID || reservedEffort(variant?.trim()) || typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(key, JSON.stringify({ model: { providerID: model.providerID, modelID: model.modelID }, variant }));
    window.dispatchEvent(new Event(workspaceDefaultModelChangedEvent));
    return true;
  } catch { return false; }
}

function subscribeWorkspaceDefault(listener: () => void) {
  window.addEventListener(workspaceDefaultModelChangedEvent, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(workspaceDefaultModelChangedEvent, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useWorkspaceDefaultModel(scope: WorkspaceModelScope | null) {
  return useSavedModelChoice(workspaceDefaultModelKey(scope));
}

function deviceDefaultKey(profileId: string | null) {
  return profileId ? `openwork.deviceDefaultModel.v1.${JSON.stringify(profileId)}` : null;
}

export function useDeviceDefaultModel(profileId: string | null) {
  return useSavedModelChoice(deviceDefaultKey(profileId));
}

export function saveDeviceDefaultModel(profileId: string | null, model: ModelRef | null) {
  const key = deviceDefaultKey(profileId);
  if (!key) return false;
  if (model) return saveModelChoice(key, model, null);
  try {
    window.localStorage.removeItem(key);
    window.dispatchEvent(new Event(workspaceDefaultModelChangedEvent));
    return true;
  } catch { return false; }
}

export function useLastUsedModel(scope: WorkspaceModelScope | null) {
  return useSavedModelChoice(lastUsedModelKey(scope));
}

function useSavedModelChoice(key: string | null) {
  const raw = useSyncExternalStore(subscribeWorkspaceDefault, () => readWorkspaceDefaultRaw(key), () => null);
  return useMemo(() => parseWorkspaceDefault(raw), [raw]);
}

export function resolveNewTaskModel(scope: WorkspaceModelScope | null, fallback: { model: ModelRef | null; variant: string | null }) {
  return readWorkspaceDefaultModel(scope) ?? fallback;
}

export type SessionChoiceOverride = {
  model?: ModelRef | null;
  variant?: string | null;
};

export type ModelPickerTarget = "default" | "session";

const parseStoredModel = (value: unknown) => {
  if (typeof value === "string") return parseModelRef(value);
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.providerID === "string" &&
    typeof record.modelID === "string"
  ) {
    return { providerID: record.providerID, modelID: record.modelID };
  }
  return null;
};

export function readStoredDefaultModel(): ModelRef {
  if (typeof window === "undefined") return DEFAULT_MODEL;
  try {
    const stored = window.localStorage.getItem(MODEL_PREF_KEY);
    return parseModelRef(stored) ?? DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

export function writeStoredDefaultModel(model: ModelRef): void {
  if (typeof window === "undefined") return;
  try {
    const value = formatModelRef(model);
    if (window.localStorage.getItem(MODEL_PREF_KEY) === value) return;
    window.localStorage.setItem(MODEL_PREF_KEY, value);
    window.dispatchEvent(new Event(storedDefaultModelChangedEvent));
  } catch {
  }
}
