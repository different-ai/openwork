import { AttachmentUploadError } from "./attachment-upload-error";
import type { FirstSubmitBlock } from "@/app/lib/analytics";
import { presentOpencodeSessionError } from "./session-error";

export function firstSubmitErrorReason(error: unknown, fallback: FirstSubmitBlock = "runtime"): FirstSubmitBlock {
  if (error instanceof AttachmentUploadError) return "attachment";
  const { kind } = presentOpencodeSessionError(error);
  switch (kind) {
    case "gateway-auth-required":
    case "gateway-provider-authentication-failed":
    case "provider-credentials": return "auth";
    case "gateway-provider-permission-denied":
    case "provider-access-denied":
    case "sandbox-trial-ended": return "policy";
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
