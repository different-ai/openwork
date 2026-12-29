import { z } from "zod";
import type { ModelRef } from "../types";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, isAutoModel } from "@/react-app/domains/models/model-catalog";
import { currentLocale, t } from "@/i18n";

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
    case "free_sandbox_ended": return { subtitle: t("app.sandbox_has_ended"), detail: t("app.ask_a_platform_admin_to_reopen_this") };
    case "free_not_enrolled": return { subtitle: t("app.not_on_for_your_organization_yet"), detail: t("app.your_organization_hasnt_turned_on_openwork") };
    case "free_not_offered": case "admin_disabled": return { subtitle: t("app.unavailable_for_your_account_here"), detail: t("app.ask_your_admin_to_check_free_model") };
    case "managed_models_disabled_for_dpa": return { subtitle: t("app.not_available_for_your_organization"), detail: t("app.openwork_free_isnt_available_under_your") };
    case "desktop_app_required": return { subtitle: t("app.desktop_app_only"), detail: t("app.openwork_free_works_in_the_openwork_desktop") };
    default: return { subtitle: t("app.not_available_for_this_account"), detail: t("app.openwork_free_isnt_available_for_this_account") };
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
  if (["anonymous_limit_exceeded", "free_allowance_exhausted", "anonymous_new_identity_capped"].includes(code)) return { state: "limit", ...known };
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
  return version ? t("app.openwork_v_or_newer", { version }) : "OpenWork";
}
export function autoPickerCopy(state: AutoPickerState, signedIn: boolean, minimumVersion?: string | null, code?: string | null, resetsAt?: string | null) {
  if (code === "email_verification_required") return { subtitle: t("app.verify_your_email"), detail: t("app.verify_your_account_email_to_use_openwork"), action: null };
  switch (state) {
    case "not_offered": return { ...notOfferedCopy(code), action: null };
    case "exhausted": {
      const back = autoResetPhrase(resetsAt ?? undefined)?.replace(/^on /, "");
      return { subtitle: back ? t("app.limit_used_up_resets", { back }) : t("app.limit_used_up"),
        detail: signedIn ? t("app.this_weeks_free_limit_is_used_up") : t("app.this_weeks_free_limit_is_used_up_2"),
        action: signedIn ? null : "Sign in" };
    }
    case "update_required": return { subtitle: t("app.needs_an_openwork_update"), detail: minimumVersion?.trim() ? t("app.update_to_to_keep_using_openwork_free", { auto_update_target: autoUpdateTarget(minimumVersion) }) : t("app.update_openwork_to_keep_using_openwork_free"), action: "Update" };
    case "unavailable": return { subtitle: t("app.temporarily_unavailable"), detail: t("app.openwork_free_is_having_trouble_right_now"), action: "Retry" };
    case "sync": return { subtitle: t("app.finishing_setup"), detail: t("app.openwork_free_is_almost_ready_reload_the"), action: "Reload" };
    case "ready": return { subtitle: t("app.free_with_a_usage_limit"), detail: t("app.free_access_ready"), action: null };
  }
}

export function autoResetPhrase(resetsAt: string | undefined, now = Date.now()): string | null {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  if (minutes < 60) return t("common.in_minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("common.in_hours", { count: hours });
  return t("common.on_2", { to_locale_date_string: new Date(at).toLocaleDateString(currentLocale(), { weekday: "long" }) });
}

const NEXT_STEP = () => t("app.pick_another_model");
function limitCopy(wall: AutoAccessWall, signedIn: boolean, now: number) {
  const back = wall.state === "limit" ? autoResetPhrase(wall.resetsAt, now) : null;
  const more = signedIn ? "" : ` ${t("app.sign_in_for_more_free_use_or")}`;
  return {
    title: back ? t("common.youve_used_openwork_free_for_now") : t("app.youve_reached_the_openwork_free_limit"),
    detail: back ? t("app.its_back", { back, more: more || ` ${NEXT_STEP()}` }) : (more.trim() || NEXT_STEP()),
  };
}

export function autoWallCopy(wall: AutoAccessWall, signedIn: boolean, now = Date.now()) {
  const technicalDetails = [wall.code ? t("common.code", { code: wall.code }) : null, wall.message ? t("common.message", { message: wall.message }) : null,
    wall.resetsAt ? t("app.resets", { resets_at: wall.resetsAt }) : null, wall.minimumVersion ? t("app.minimum_version", { minimum_version: wall.minimumVersion }) : null]
    .filter(Boolean).join("\n") || null;
  const copy = (() => {
    if (wall.code === "email_verification_required") return { title: t("app.verify_your_email_to_use_openwork_free"), detail: t("app.one_verification_covers_all_your_workspaces") };
    switch (wall.state) {
      case "unavailable": return { title: t("app.openwork_free_is_busy_right_now"), detail: t("app.pick_another_model_to_keep_going_or") };
      case "sync": return { title: t("app.openwork_free_is_still_getting_ready"), detail: t("app.wait_a_moment_or_pick_another_model") };
      case "not_offered":
        if (wall.code === "free_sandbox_ended") return { title: t("app.this_sandbox_has_ended"), detail: notOfferedCopy(wall.code).detail };
        if (wall.code === "free_not_enrolled") return { title: t("app.openwork_free_isnt_on_for_your_organization"), detail: t("app.an_admin_can_turn_it_on", { next_step: NEXT_STEP() }) };
        if (wall.code === "managed_models_disabled_for_dpa") return { title: t("app.openwork_free_isnt_available_for_your"), detail: NEXT_STEP() };
        if (wall.code === "free_not_offered" || wall.code === "admin_disabled") return { title: t("app.you_dont_have_access_to_openwork_free"), detail: notOfferedCopy(wall.code).detail };
        return { title: t("app.openwork_free_isnt_available_here"), detail: notOfferedCopy(wall.code).detail };
      case "limit": case "update": return limitCopy(wall, signedIn, now);
    }
  })();
  return { ...copy, technicalDetails };
}

export function openAlternativeModelPicker(sessionId: string) {
  window.dispatchEvent(new CustomEvent(openComposerModelPickerEvent, { detail: { sessionId, focusAlternative: true } }));
}
