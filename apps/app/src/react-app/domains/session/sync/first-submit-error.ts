import { AttachmentUploadError } from "./attachment-upload-error";
import type { FirstSubmitBlock } from "@/app/lib/analytics";
import { isFirstSubmitAutoAccessCode, isFirstSubmitDetail, type FirstSubmitDetail } from "@openwork/product-analytics";
import { autoAccessWallSchema, type AutoAccessWall } from "@/app/lib/inference-access";
import { presentOpencodeSessionError, taskRunErrorAnalytics } from "./session-error";

const detailByWallState = {
  limit: "auto_access_limit",
  update: "desktop_update_required",
  unavailable: "auto_access_unavailable",
  sync: "model_sync_pending",
  not_offered: "free_not_offered",
} as const satisfies Record<AutoAccessWall["state"], FirstSubmitDetail>;

function autoAccessDetail(wall: AutoAccessWall): FirstSubmitDetail {
  if (wall.code === undefined) return detailByWallState[wall.state];
  return isFirstSubmitAutoAccessCode(wall.code) ? wall.code : "unknown";
}

export function firstSubmitErrorDetail(error: unknown): FirstSubmitDetail {
  try {
    if (error instanceof AttachmentUploadError) return "attachment_upload_failed";
    const wall = autoAccessWallSchema.safeParse(error && typeof error === "object" && "wall" in error ? error.wall : error);
    if (wall.success) return autoAccessDetail(wall.data);
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (isFirstSubmitAutoAccessCode(code)) return code;

    const presentation = presentOpencodeSessionError(error);
    if (presentation.autoAccessWall) return autoAccessDetail(presentation.autoAccessWall);
    const { reason } = taskRunErrorAnalytics(error, presentation);
    return isFirstSubmitDetail(reason) ? reason : "unknown";
  } catch {
    return "unknown";
  }
}

export function firstSubmitErrorReason(error: unknown, fallback: FirstSubmitBlock = "runtime"): FirstSubmitBlock {
  if (error instanceof AttachmentUploadError) return "attachment";
  const { kind } = presentOpencodeSessionError(error);
  switch (kind) {
    case "gateway-auth-required":
    case "gateway-provider-authentication-failed":
    case "provider-credentials": return "auth";
    case "gateway-provider-permission-denied":
    case "provider-payment-required":
    case "provider-access-denied":
    case "sandbox-trial-ended": return "policy";
    case "provider-request-rejected":
    case "provider-request-too-large":
    case "model-unavailable":
    case "gateway-selection-required":
    case "free-model-limit": return "model";
    case "attachment-unsupported": return "attachment";
    case "network-unavailable":
    case "provider-unreachable":
    case "provider-timeout":
    case "provider-connection-dropped": return "network";
    default: return fallback;
  }
}
