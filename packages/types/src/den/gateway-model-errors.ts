export const GATEWAY_MODEL_ERRORS = {
  openwork_gateway_key_rejected: "Key rejected. Ask an organization admin to replace the key, or change model.",
  openwork_gateway_member_key_rejected: "Key rejected. Replace your key in AI Providers, or change model.",
  openwork_gateway_out_of_credit: "Out of credit. Ask an organization admin to add credit, or change model.",
  openwork_gateway_member_out_of_credit: "Out of credit. Add credit to your provider account, or change model.",
  openwork_gateway_sign_in_required: "Sign in again in AI Providers, or change model.",
  openwork_gateway_model_denied: "Model not available. Change model or ask an organization admin for access.",
} as const;
export type GatewayModelError = keyof typeof GATEWAY_MODEL_ERRORS;
export function gatewayModelError(code: unknown): code is GatewayModelError {
  return typeof code === "string" && Object.hasOwn(GATEWAY_MODEL_ERRORS, code);
}

function isErrorRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function gatewayModelFailure(value: unknown): GatewayModelError | null {
  const candidates: unknown[] = [value];
  for (let index = 0; index < candidates.length && index < 24; index++) {
    const item = candidates[index];
    if (typeof item === "string" && item.length <= 16_384 && item.includes("openwork_gateway")) {
      const start = item.indexOf("{");
      if (start >= 0) {
        try { candidates.push(JSON.parse(item.slice(start))); } catch {}
      }
      continue;
    }
    if (!isErrorRecord(item)) continue;
    if (item.source === "openwork_gateway" && gatewayModelError(item.code)) return item.code;
    for (const key of ["error", "data", "cause", "responseBody", "body", "message", "response"]) {
      if (item[key] != null && item[key] !== item) candidates.push(item[key]);
    }
  }
  return null;
}
