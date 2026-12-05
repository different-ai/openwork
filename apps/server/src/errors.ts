import type { ApiErrorBody } from "./types.js";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class EngineV2NotRunningBeforeForward extends ApiError {
  constructor(message: string) {
    super(503, "engine_v2_preview_not_running", message);
  }
}

export const SESSION_CREATE_ADMISSION_HEADER = "X-OpenWork-Session-Create-Admission";

export function sessionCreateAdmissionHeaders(method: string, path: string, error: ApiError): Record<string, string> {
  return method === "POST" && /^\/opencode2\/api\/session\/?$/.test(path) && error instanceof EngineV2NotRunningBeforeForward
    ? { [SESSION_CREATE_ADMISSION_HEADER]: "not-admitted" } : {};
}

export function formatError(err: ApiError): ApiErrorBody {
  return {
    code: err.code,
    message: err.message,
    details: err.details,
  };
}
