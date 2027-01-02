import { z } from "zod";
import type { ModelRef } from "../types";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, isAutoModel } from "@/react-app/domains/models/model-catalog";

export function providerKeyErrorCode(value: unknown) {
  if (typeof value !== "string" || value.length > 64) return null;
  switch (value.trim().toLowerCase()) {
    case "invalid_api_key": return "invalid_api_key";
    case "expired_api_key":
    case "api_key_expired": return "api_key_expired";
    default: return null;
  }
}

export const desktopFreeAccessStatusSchema = z.object({
  state: z.enum(["ready", "update_required", "unavailable", "exhausted"]),
  code: z.string().nullable(),
  currentVersion: z.string(),
  minimumVersion: z.string().nullable(),
  providerID: z.string(),
  modelID: z.string(),
  allowance: z.object({ resetsAt: z.string(), limitUsd: z.number().finite().nonnegative(), usedUsd: z.number().finite().nonnegative(), remainingUsd: z.number().finite().nonnegative(), unlimited: z.boolean().optional() }).nullable(),
  defaultPinned: z.boolean().optional(),
}).refine((status) => status.state !== "ready" || Boolean(status.allowance), "Ready Auto access requires a verified allowance");
export type DesktopFreeAccessStatus = z.infer<typeof desktopFreeAccessStatusSchema>;
export const autoAccessWallSchema = z.object({ state: z.enum(["limit", "update", "unavailable", "sync", "not_offered"]), resetsAt: z.string().optional(), minimumVersion: z.string().optional(), code: z.string().optional(),
  message: z.string().max(2000).optional() });
export type AutoAccessWall = z.infer<typeof autoAccessWallSchema>;
export function messageAutoAccessWall(metadata: unknown) {
  const parsed = autoAccessWallSchema.safeParse(metadata && typeof metadata === "object" ? Reflect.get(metadata, "autoAccessWall") : null);
  return parsed.success ? parsed.data : null;
}
export type AutoAccessBlock = { outcome: "blocked"; reason: "auto-access"; wall: AutoAccessWall };
export class AutoAccessRejected extends Error {
  constructor(readonly wall: AutoAccessWall) { super("Auto access blocked"); }
}
export const autoAccessRefreshEvent = "openwork.auto-access-refresh";
export const openComposerModelPickerEvent = "openwork-open-composer-model-picker";

export function unavailableDesktopFreeStatus(): DesktopFreeAccessStatus {
  return { state: "unavailable", code: null, currentVersion: "", minimumVersion: null,
    providerID: AUTO_PROVIDER_ID, modelID: AUTO_MODEL_ID, allowance: null };
}

export function autoAccessWall(status: DesktopFreeAccessStatus): AutoAccessWall | null {
  if (status.state === "ready") return null;
  if (autoNotOffered(status)) return { state: "not_offered", code: status.code ?? undefined };
  return { state: status.state === "exhausted" ? "limit" : status.state === "update_required" ? "update" : "unavailable",
    resetsAt: status.allowance?.resetsAt, minimumVersion: status.minimumVersion ?? undefined, code: status.code ?? undefined };
}

export function freeAutoSwitchedOff(status: { code?: string | null } | null | undefined): boolean {
  return status?.code === "free_disabled" || status?.code === "inference_disabled";
}

const NOT_OFFERED_CODES = ["free_sandbox_ended", "free_not_enrolled", "free_not_offered", "admin_disabled", "not_eligible", "member_free_policy_denied", "managed_models_disabled_for_dpa", "desktop_build_unverified", "desktop_app_required"];
export function autoNotOffered(status: { code?: string | null } | null | undefined): boolean {
  return typeof status?.code === "string" && NOT_OFFERED_CODES.includes(status.code);
}
export function canRetryAutoAccessWall(wall: AutoAccessWall): boolean {
  return (wall.state === "limit" || wall.state === "unavailable" || wall.state === "sync")
    && !autoNotOffered(wall) && !freeAutoSwitchedOff(wall) && !autoQuietlyUnavailable(wall);
}

const QUIET_CODES = ["desktop_build_unverified", "desktop_update_required"];
export function autoQuietlyUnavailable(status: { code?: string | null } | null | undefined): boolean {
  return typeof status?.code === "string" && QUIET_CODES.includes(status.code);
}
function notOfferedCopy(code?: string | null) {
  switch (code) {
    case "free_sandbox_ended": return { subtitle: "Sandbox has ended", detail: "Ask a platform admin to reopen this sandbox to use OpenWork Free." };
    case "free_not_enrolled": return { subtitle: "Not on for your organization yet", detail: "Your organization hasn’t turned on OpenWork Free yet. An admin can turn it on. Other models still work." };
    case "free_not_offered": case "admin_disabled": return { subtitle: "Unavailable for your account here", detail: "Ask your admin to check Free model access for your account." };
    case "managed_models_disabled_for_dpa": return { subtitle: "Not available for your organization", detail: "OpenWork Free isn’t available under your organization’s data agreement. Other models still work." };
    case "desktop_app_required": return { subtitle: "Desktop app only", detail: "OpenWork Free works in the OpenWork desktop app. Other models still work." };
    default: return { subtitle: "Not available for this account", detail: "OpenWork Free isn’t available for this account. Other models still work." };
  }
}

export function modelForNewTask(model: ModelRef | null, status: { code?: string | null } | null | undefined, pending = false): ModelRef | null {
  return model && isAutoModel(model) && (pending || freeAutoSwitchedOff(status) || autoNotOffered(status)) ? null : model;
}

export function autoAccessWallFromError(value: unknown, model?: ModelRef | null, depth = 0): AutoAccessWall | null {
  if ((model && !isAutoModel(model)) || depth > 6 || value == null) return null;
  if (typeof value === "string") {
    if (value.length > 65_536 || !value.trimStart().startsWith("{")) return null;
    try { return autoAccessWallFromError(JSON.parse(value), model, depth + 1); } catch { return null; }
  }
  if (typeof value !== "object") return null;
  const parsed = desktopFreeAccessStatusSchema.safeParse(value);
  if (parsed.success) return autoAccessWall(parsed.data);
  const code = Reflect.get(value, "code");
  const rawMessage = Reflect.get(value, "message");
  const known = typeof code === "string" ? { code, ...(typeof rawMessage === "string" && rawMessage.trim() ? { message: rawMessage.trim().slice(0, 2000) } : {}) } : {};
  if (code === "email_verification_required") return { state: "unavailable", ...known };
  if (code === "desktop_update_required") {
    const minimumVersion = Reflect.get(value, "minimumVersion");
    return typeof minimumVersion === "string" && minimumVersion.trim() ? { state: "update", minimumVersion, ...known } : { state: "update", ...known };
  }
  if (["anonymous_limit_exceeded", "free_allowance_exhausted", "anonymous_new_identity_capped"].includes(code)) {
    const resetsAt = z.iso.datetime().safeParse(Reflect.get(value, "resetsAt"));
    return { state: "limit", ...known, ...(resetsAt.success && { resetsAt: resetsAt.data }) };
  }
  if (["anonymous_capacity_exceeded", "anonymous_unavailable", "free_auto_busy"].includes(code)) return { state: "unavailable", ...known };
  if (model && isAutoModel(model)) {
    if (["free_member_unavailable", "free_inference_upstream_error", "free_inference_upstream_unavailable", "request_log_unavailable",
      "managed_models_policy_unavailable", "invalid_api_key"].includes(code)) return { state: "unavailable", ...known };
    if (["inference_disabled", "free_principal_rejected", "free_disabled"].includes(code)) return { state: "not_offered", ...known };
  }
  if (code === "model_sync_pending") return { state: "sync", ...known };
  if (typeof code === "string" && autoNotOffered({ code })) return { state: "not_offered", ...known };
  for (const key of ["details", "error", "data", "responseBody", "message", "cause"]) {
    const wall = autoAccessWallFromError(Reflect.get(value, key), model, depth + 1);
    if (wall) return wall;
  }
  return null;
}

export async function preflightAutoSubmission(input: {
  model: ModelRef;
  client: { desktopFreePreflight: () => Promise<DesktopFreeAccessStatus> };
  isCurrent: () => boolean;
}): Promise<AutoAccessBlock | { outcome: "cancelled"; reason: "context_changed" } | null> {
  if (input.model.providerID !== AUTO_PROVIDER_ID || !isAutoModel(input.model)) return null;
  if (!input.isCurrent()) return { outcome: "cancelled", reason: "context_changed" };
  const status = await input.client.desktopFreePreflight().catch(() => unavailableDesktopFreeStatus());
  if (!input.isCurrent()) return { outcome: "cancelled", reason: "context_changed" };
  const wall = autoAccessWall(status);
  return wall ? { outcome: "blocked", reason: "auto-access", wall } : null;
}

export type AutoPickerState = "ready" | "exhausted" | "update_required" | "unavailable" | "sync" | "not_offered";
export function autoUpdateTarget(minimumVersion?: string | null) {
  const version = minimumVersion?.trim().replace(/^v/, "");
  return version ? `OpenWork v${version} or newer` : "OpenWork";
}
export function autoPickerCopy(state: AutoPickerState, signedIn: boolean, minimumVersion?: string | null, code?: string | null, resetsAt?: string | null) {
  if (code === "email_verification_required") return { subtitle: "Verify your email", detail: "Verify your account email to use OpenWork Free.", action: null };
  switch (state) {
    case "not_offered": return { ...notOfferedCopy(code), action: null };
    case "exhausted": {
      const back = autoResetPhrase(resetsAt ?? undefined)?.replace(/^on /, "");
      return { subtitle: back ? `Limit used up · resets ${back}` : "Limit used up",
        detail: signedIn ? "This week’s free limit is used up. Pick another model to keep going." : "This week’s free limit is used up. Sign in for a larger free limit.",
        action: signedIn ? null : "Sign in" };
    }
    case "update_required": return { subtitle: "Needs an OpenWork update", detail: minimumVersion?.trim() ? `Update to ${autoUpdateTarget(minimumVersion)} to keep using OpenWork Free. Your draft is kept.` : "Update OpenWork to keep using OpenWork Free. Your draft is kept.", action: "Update" };
    case "unavailable": return { subtitle: "Temporarily unavailable", detail: "OpenWork Free is having trouble right now. Other models still work.", action: "Retry" };
    case "sync": return { subtitle: "Finishing setup", detail: "OpenWork Free is almost ready. Reload the workspace if it doesn’t appear.", action: "Reload" };
    case "ready": return { subtitle: "Free with a usage limit", detail: "Free access ready", action: null };
  }
}

export function autoResetPhrase(resetsAt: string | undefined, now = Date.now()): string | null {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  return `on ${new Date(at).toLocaleDateString(undefined, { weekday: "long" })}`;
}

const NEXT_STEP = "Pick another model to keep going.";
function limitCopy(wall: AutoAccessWall, signedIn: boolean, now: number) {
  const back = wall.state === "limit" ? autoResetPhrase(wall.resetsAt, now) : null;
  const more = signedIn ? "" : " Sign in for more free use, or pick another model.";
  return {
    title: back ? "You’ve used OpenWork Free for now" : "You’ve reached the OpenWork Free limit",
    detail: back ? `It’s back ${back}.${more || ` ${NEXT_STEP}`}` : (more.trim() || NEXT_STEP),
  };
}

export function autoWallCopy(wall: AutoAccessWall, signedIn: boolean, now = Date.now()) {
  const technicalDetails = [wall.code ? `Code: ${wall.code}` : null, wall.message ? `Message: ${wall.message}` : null,
    wall.resetsAt ? `Resets: ${wall.resetsAt}` : null, wall.minimumVersion ? `Minimum version: ${wall.minimumVersion}` : null]
    .filter(Boolean).join("\n") || null;
  const copy = (() => {
    if (wall.code === "email_verification_required") return { title: "Verify your email to use OpenWork Free", detail: "One verification covers all your workspaces." };
    switch (wall.state) {
      case "unavailable": return { title: "OpenWork Free is busy right now", detail: "Pick another model to keep going, or try OpenWork Free again in a bit." };
      case "sync": return { title: "OpenWork Free is still getting ready", detail: "Wait a moment, or pick another model to keep going." };
      case "not_offered":
        if (wall.code === "free_sandbox_ended") return { title: "This sandbox has ended", detail: notOfferedCopy(wall.code).detail };
        if (wall.code === "free_not_enrolled") return { title: "OpenWork Free isn’t on for your organization yet", detail: `An admin can turn it on. ${NEXT_STEP}` };
        if (wall.code === "managed_models_disabled_for_dpa") return { title: "OpenWork Free isn’t available for your organization", detail: NEXT_STEP };
        if (wall.code === "free_not_offered" || wall.code === "admin_disabled") return { title: "You don’t have access to OpenWork Free in this organization", detail: notOfferedCopy(wall.code).detail };
        return { title: "OpenWork Free isn’t available here", detail: notOfferedCopy(wall.code).detail };
      case "limit": case "update": return limitCopy(wall, signedIn, now);
    }
  })();
  return { ...copy, technicalDetails };
}

export function openAlternativeModelPicker(sessionId: string) {
  window.dispatchEvent(new CustomEvent(openComposerModelPickerEvent, { detail: { sessionId, focusAlternative: true } }));
}

const transportFailures = {
  econnrefused: "refused", enotfound: "dns", eai_again: "dns",
  econnreset: "reset", und_err_socket: "reset",
  etimedout: "timeout", und_err_connect_timeout: "connect_timeout",
  und_err_headers_timeout: "headers_timeout", und_err_body_timeout: "body_timeout",
  cert_has_expired: "tls", err_tls_cert_altname_invalid: "tls",
  unable_to_verify_leaf_signature: "tls", self_signed_cert_in_chain: "tls",
  depth_zero_self_signed_cert: "tls",
} as const;

type TransportCode = keyof typeof transportFailures;
type ProviderFailureEvidence = {
  status: number | null;
  statusSource: "error" | "response" | "cause" | "none";
  transportCode: TransportCode | null;
  transportFailure: typeof transportFailures[TransportCode] | null;
};

function providerErrorField(record: unknown, key: string): unknown {
  return record && typeof record === "object" ? Reflect.get(record, key) : undefined;
}

function isTransportCode(value: string): value is TransportCode {
  return Object.hasOwn(transportFailures, value);
}

function transportCode(raw: unknown): TransportCode | null {
  if (typeof raw !== "string" || raw.length > 64) return null;
  const code = raw.toLowerCase();
  return isTransportCode(code) ? code : null;
}

function statusNumber(raw: unknown): number | null {
  const value = typeof raw === "string" && /^[1-5]\d\d$/.test(raw) ? Number(raw) : raw;
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

export function providerFailureEvidence(error: unknown, options?: { native: boolean }): ProviderFailureEvidence {
  const data = providerErrorField(error, "data");
  const roots = options?.native ? [data, error] : [error, data];
  let status: number | null = null;
  let statusSource: "error" | "response" | "cause" | "none" = "none";
  let code: TransportCode | null = null;
  function inspect(record: unknown, source: "error" | "response" | "cause") {
    if (!record || typeof record !== "object") return;
    if (source !== "response") code ??= transportCode(providerErrorField(record, "code")) ?? transportCode(providerErrorField(record, "errorCode"));
    for (const key of ["statusCode", "status"]) {
      const candidate = statusNumber(providerErrorField(record, key));
      if (candidate === null || (status !== null && !(options?.native && status === 429 && source !== "cause"))) continue;
      status = candidate;
      statusSource = source;
    }
  }
  for (const root of roots) inspect(root, "error");
  for (const root of roots) inspect(providerErrorField(root, "response"), "response");
  for (const root of roots) {
    let cause = providerErrorField(root, "cause");
    for (let depth = 0; cause && depth < 4; depth++, cause = providerErrorField(cause, "cause")) {
      for (const entry of [cause, providerErrorField(cause, "data")]) {
        inspect(entry, "cause");
        inspect(providerErrorField(entry, "response"), "cause");
      }
    }
  }
  const metadata = providerErrorField(data, "metadata");
  const originalSource = providerErrorField(metadata, "httpStatusSource");
  code ??= transportCode(providerErrorField(metadata, "transportCode"));
  return {
    status,
    statusSource: status !== null && (originalSource === "cause" || originalSource === "response") ? originalSource : statusSource,
    transportCode: code,
    transportFailure: code ? transportFailures[code] : null,
  };
}
