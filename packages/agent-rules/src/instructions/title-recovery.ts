export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function correction(body: string, value: unknown): { body: string; parameter: string } | null {
  if (!record(value) || !record(value.error)) return null;
  const error = value.error;
  if (error.code !== "unsupported_value" && error.code !== "unsupported_parameter") return null;
  const parameter = error.param;
  if (parameter !== "reasoning.effort" && parameter !== "reasoning_effort"
    && parameter !== "temperature" && parameter !== "top_p") return null;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return null; }
  if (!record(parsed)) return null;
  const target = parameter === "reasoning.effort" ? parsed.reasoning : parsed;
  const key = parameter === "reasoning.effort" ? "effort" : parameter;
  if (!record(target) || !Object.hasOwn(target, key)) return null;

  const message = typeof error.message === "string" ? error.message : "";
  const supported = /Supported values are:\s*([^\n]+)/i.exec(message)?.[1] ?? "";
  const efforts = new Set([...supported.matchAll(/['"](none|minimal|low|medium|high|xhigh|max)['"]/g)]
    .map((match) => match[1]));
  const effort = ["low", "minimal", "medium", "high", "xhigh", "max", "none"]
    .find((candidate) => efforts.has(candidate) && candidate !== target[key]);
  if ((parameter === "reasoning.effort" || parameter === "reasoning_effort") && effort) target[key] = effort;
  else delete target[key];
  return { body: JSON.stringify(parsed), parameter };
}

export function failure(status: number, value?: unknown): string {
  const messages = typeof value === "string" ? [value] : record(value) ? [value.message, value.__type] : [];
  if (status === 403 && messages.some((part) =>
    typeof part === "string" && /SignatureDoesNotMatch|signature we calculated does not match/i.test(part))) {
    return "signature_rejected";
  }
  if (status === 401 || status === 403) return "access_rejected";
  if (status === 404) return "model_or_endpoint_missing";
  if (status === 429) return "rate_or_quota_limited";
  if (status === 400 || status === 422) return "request_rejected";
  return "provider_error";
}
