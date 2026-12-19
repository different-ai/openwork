import { z } from "zod";
import { currentLocale, t } from "@/i18n";
import {
  INFERENCE_WINDOW_TYPES,
  OPENWORK_MODELS_ALLOWANCE_ERROR_CODE,
  OPENWORK_MODELS_ALLOWANCE_MESSAGE,
  OPENWORK_MODELS_ALLOWANCE_SOURCE,
  isInferenceWindowType,
  type InferenceWindowType,
} from "@openwork/types/den/inference";

export const openWorkModelsLimitSchema = z.object({
  windowType: z.enum(INFERENCE_WINDOW_TYPES).nullable(),
  resetAt: z.iso.datetime().nullable(),
});
export type OpenWorkModelsLimit = z.infer<typeof openWorkModelsLimitSchema>;

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" && key in value ? Reflect.get(value, key) : undefined;
}

function header(headers: unknown, name: string): string | null {
  if (headers instanceof Headers) return headers.get(name);
  if (!headers || typeof headers !== "object") return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === "string") return value;
  }
  return null;
}

function allowanceBody(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 16_384) return false;
  const start = value.indexOf("{");
  if (start < 0) return false;
  try {
    const parsed: unknown = JSON.parse(value.slice(start));
    const error = field(parsed, "error");
    return field(error, "code") === OPENWORK_MODELS_ALLOWANCE_ERROR_CODE && field(error, "source") === OPENWORK_MODELS_ALLOWANCE_SOURCE;
  } catch {
    return false;
  }
}

export function parseOpenWorkModelsLimitError(value: unknown, now = Date.now()): OpenWorkModelsLimit | null {
  const records = [value, field(value, "data"), field(value, "cause"), field(field(value, "cause"), "data")];
  const statuses = records.flatMap((record) => [field(record, "statusCode"), field(record, "status")]).filter((status) => typeof status === "number");
  if (statuses.some((status) => status !== 429)) return null;
  for (const record of records) {
    const headers = field(record, "responseHeaders");
    const marked = header(headers, "x-openwork-error-code") === OPENWORK_MODELS_ALLOWANCE_ERROR_CODE
      && header(headers, "x-openwork-usage-state") === "blocked";
    const body = allowanceBody(field(record, "responseBody")) || allowanceBody(field(record, "message"));
    const http429 = statuses.includes(429) || /\bHTTP 429\b/.test(String(field(record, "message") ?? ""));
    const gatewayMessage = field(record, "message") === OPENWORK_MODELS_ALLOWANCE_MESSAGE;
    if (!(http429 && (marked || body)) && !gatewayMessage) continue;
    const windowType = header(headers, "x-openwork-limit-window-type");
    const resetHeader = header(headers, "x-openwork-limit-reset-at");
    const retryAfter = Number(header(headers, "retry-after") ?? NaN);
    const resetAt = resetHeader && Number.isFinite(Date.parse(resetHeader)) ? new Date(Date.parse(resetHeader)).toISOString()
      : Number.isFinite(retryAfter) && retryAfter > 0 ? new Date(now + retryAfter * 1000).toISOString() : null;
    return { windowType: isInferenceWindowType(windowType) ? windowType : null, resetAt };
  }
  return null;
}

export function usageLimitResetPhrase(resetAt: string | null | undefined, now = Date.now()): string | null {
  const at = resetAt ? Date.parse(resetAt) : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  if (minutes < 60) return t("settings.usage.in_minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("settings.usage.in_hours", { count: hours });
  return t("settings.usage.on_weekday", { weekday: new Date(at).toLocaleDateString(currentLocale(), { weekday: "long" }) });
}

const windowNameKeys: Record<InferenceWindowType, string> = {
  five_hour: "settings.usage.window_five_hour", weekly: "settings.usage.window_weekly", monthly: "settings.usage.window_monthly",
};

export function openWorkModelsLimitCopy(limit: OpenWorkModelsLimit, workspaceName: string | null, now = Date.now()) {
  const back = usageLimitResetPhrase(limit.resetAt, now);
  return {
    title: t("settings.usage.models_allowance_used", { workspace: workspaceName?.trim() || t("settings.usage.your_workspace") }),
    reset: back ? t("settings.usage.allowance_resets", { allowance: limit.windowType ? t(windowNameKeys[limit.windowType]) : t("settings.usage.allowance"), time: back }) : null,
  };
}

export type UsageLimitKind = "free_auto" | "models_allowance";
export type UsageLimitActionId = "sign_in" | "get_models" | "add_team_provider" | "upgrade_plan" | "ask_admin" | "use_another_model";
export type UsageLimitAction = {
  id: UsageLimitActionId;
  label: string;
  emphasis: "primary" | "secondary" | "tertiary";
  lockedReason?: string;
};

export type UsageLimitViewer = {
  signedIn: boolean;
  canBuy: boolean;
  modelsOffered: boolean;
  planUpgrade?: boolean;
};

const useAnotherModel = (): UsageLimitAction => ({ id: "use_another_model", label: t("settings.usage.use_another_model"), emphasis: "tertiary" });

export function usageLimitActions(kind: UsageLimitKind, viewer: UsageLimitViewer): UsageLimitAction[] {
  if (kind === "free_auto") {
    if (!viewer.signedIn) {
      return [
        { id: "sign_in", label: t("settings.usage.sign_in_free"), emphasis: "primary" },
        ...(viewer.modelsOffered ? [{ id: "get_models", label: t("settings.usage.get_models"), emphasis: "secondary" } satisfies UsageLimitAction] : []),
        useAnotherModel(),
      ];
    }
    if (!viewer.modelsOffered) return [{ ...useAnotherModel(), emphasis: "primary" }];
    return viewer.canBuy
      ? [{ id: "get_models", label: t("settings.usage.get_models"), emphasis: "primary" }, useAnotherModel()]
      : [{ id: "ask_admin", label: t("settings.usage.ask_admin_models"), emphasis: "primary", lockedReason: t("settings.usage.only_admins_models") }, useAnotherModel()];
  }
  if (!viewer.canBuy) {
    return [{ id: "ask_admin", label: t("settings.usage.ask_admin_more"), emphasis: "primary", lockedReason: t("settings.usage.admins_provider_plan") }, useAnotherModel()];
  }
  return [
    { id: "add_team_provider", label: t("settings.usage.add_team_provider"), emphasis: "primary" },
    ...(viewer.planUpgrade ? [{ id: "upgrade_plan", label: t("settings.usage.upgrade_plan"), emphasis: "secondary" } satisfies UsageLimitAction] : []),
    useAnotherModel(),
  ];
}
