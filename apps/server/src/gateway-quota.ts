import { GATEWAY_QUOTA_ADAPTER, PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE, GATEWAY_EARLY_BUDGET_HEADER, GATEWAY_EARLY_UPSTREAM_READY } from "@openwork/types/den/inference";
import {
  GATEWAY_USAGE_LIMIT_ERROR_CODE,
  hasGatewayUsageLimitHttpMarker,
} from "@openwork/types/den/gateway-usage-limits";
import {
  OPENWORK_MODELS_ALLOWANCE_ERROR_CODE,
  OPENWORK_MODELS_ALLOWANCE_SOURCE,
  hasOpenWorkModelsAllowanceHttpMarker,
} from "@openwork/types/den/inference";
import { KEYLESS_LIMIT_CODE } from "./keyless-provider.js";

export const GATEWAY_QUOTA_MESSAGE = "You have reached your AI Gateway usage limit.";
const MAX_ERROR_BYTES = 16_384;
const MAX_EARLY_PREFIX_BYTES = 2 * 1024 * 1024;
const BODY_TIMEOUT_MS = 5_000;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function gatewayBase(id: string, baseURL: unknown): URL | undefined {
  if (!/^ipr_[a-z0-9]+$/.test(id) || typeof baseURL !== "string") return;
  try {
    const url = new URL(baseURL);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    url.pathname = url.pathname.replace(/\/+$/, "");
    if (!url.pathname.endsWith(`/api/v1/providers/${id}`)) return;
    return url;
  } catch {
    return;
  }
}

export function openWorkModelsBase(id: string, baseURL: unknown): URL | undefined {
  if (id !== "openwork" || typeof baseURL !== "string") return;
  try {
    const url = new URL(baseURL);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    url.pathname = url.pathname.replace(/\/+$/, "");
    if (!url.pathname.endsWith("/api/v1")) return;
    return url;
  } catch {
    return;
  }
}

export async function isOpenWorkModelsAllowanceResponse(base: URL, url: URL, response: Response): Promise<boolean> {
  if (url.origin !== base.origin || !url.pathname.startsWith(`${base.pathname}/`)
    || (response.url && new URL(response.url).origin !== base.origin)
    || !hasOpenWorkModelsAllowanceHttpMarker(response)) return false;
  const body = await readBoundedJson(response);
  return record(body) && record(body.error)
    && body.error.code === OPENWORK_MODELS_ALLOWANCE_ERROR_CODE
    && body.error.source === OPENWORK_MODELS_ALLOWANCE_SOURCE;
}

export async function isKeylessLimitResponse(base: URL, url: URL, response: Response): Promise<boolean> {
  if (response.status !== 429 || url.origin !== base.origin || !url.pathname.startsWith(`${base.pathname}/`)) return false;
  const body = await readBoundedJson(response);
  return record(body) && record(body.error) && body.error.code === KEYLESS_LIMIT_CODE;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), BODY_TIMEOUT_MS);
  });
  const read = async (): Promise<unknown> => {
    let size = 0;
    let text = "";
    const decoder = new TextDecoder();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_ERROR_BYTES) return null;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  };
  try {
    return await Promise.race([read(), expired]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
}

type GatewayQuotaCode = typeof GATEWAY_USAGE_LIMIT_ERROR_CODE | typeof PROVIDER_BUDGET_ERROR_CODE;
export type GatewayQuota = { code: GatewayQuotaCode; message: string };

function readQuotaError(body: unknown): GatewayQuota | null {
  if (!record(body) || !record(body.error) || body.error.source !== "openwork_gateway" || body.error.type !== "usage_limit_error") return null;
  if (body.error.code === GATEWAY_USAGE_LIMIT_ERROR_CODE && body.error.message === GATEWAY_QUOTA_MESSAGE) {
    return { code: GATEWAY_USAGE_LIMIT_ERROR_CODE, message: GATEWAY_QUOTA_MESSAGE };
  }
  if (body.error.code === PROVIDER_BUDGET_ERROR_CODE && body.error.message === PROVIDER_BUDGET_ERROR_MESSAGE) {
    return { code: PROVIDER_BUDGET_ERROR_CODE, message: PROVIDER_BUDGET_ERROR_MESSAGE };
  }
  return null;
}

async function readEarlyBudgetError(response: Response, signal?: AbortSignal): Promise<GatewayQuota | null> {
  if (signal?.aborted) return null;
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    let line = "";
    let event = "";
    let lineBytes = 0;
    let prefixBytes = 0;
    const decoder = new TextDecoder();
    while (!signal?.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return null;
      let offset = 0;
      while (offset < chunk.value.length) {
        const newline = chunk.value.indexOf(10, offset);
        const end = newline < 0 ? chunk.value.length : newline;
        lineBytes += end - offset;
        prefixBytes += end - offset + Number(newline >= 0);
        if (lineBytes > MAX_ERROR_BYTES || prefixBytes > MAX_EARLY_PREFIX_BYTES) return null;
        line += decoder.decode(chunk.value.subarray(offset, end), { stream: newline < 0 });
        if (newline < 0) break;
        const frame = line.replace(/\r$/, "");
        if (frame === GATEWAY_EARLY_UPSTREAM_READY) return null;
        if (frame === "") event = "";
        else if (frame.startsWith("event:")) event = frame.slice(6).trim();
        else if (frame.startsWith("data:")) {
          if (event !== "error") return null;
          const quota = readQuotaError(JSON.parse(frame.slice(5)));
          return quota?.code === PROVIDER_BUDGET_ERROR_CODE ? quota : null;
        }
        offset = newline + 1;
        lineBytes = 0;
        line = "";
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
  }
}

export async function gatewayQuotaResponse(base: URL, url: URL, response: Response, signal?: AbortSignal): Promise<GatewayQuota | null> {
  const sameGateway = (target: URL) => target.origin === base.origin && target.pathname.startsWith(`${base.pathname}/`);
  if (!sameGateway(url) || (response.url && !sameGateway(new URL(response.url)))) return null;
  if (response.status === 200 && response.headers.get(GATEWAY_EARLY_BUDGET_HEADER) === "1"
    && /^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")) return readEarlyBudgetError(response, signal);
  const providerBudget = response.status === 429 && response.headers.get("x-openwork-error-code") === PROVIDER_BUDGET_ERROR_CODE
    && response.headers.get("x-openwork-usage-state") === "blocked" && response.headers.get("x-should-retry") === "false";
  if (!providerBudget && !hasGatewayUsageLimitHttpMarker(response)) return null;
  const quota = readQuotaError(await readBoundedJson(response));
  return quota?.code === (providerBudget ? PROVIDER_BUDGET_ERROR_CODE : GATEWAY_USAGE_LIMIT_ERROR_CODE) ? quota : null;
}

export function gatewayQuotaBody(quota: GatewayQuota, providerId: string) {
  return { error: { code: quota.code, message: quota.message, type: "usage_limit_error", source: "openwork_gateway",
    ...(quota.code === PROVIDER_BUDGET_ERROR_CODE ? { adapter: GATEWAY_QUOTA_ADAPTER, provider_id: providerId } : {}),
  } };
}

export function gatewayQuotaHeaders(headers: Headers, quota: GatewayQuota): Headers {
  const blocked = new Headers(headers);
  blocked.set("x-openwork-error-code", quota.code);
  blocked.set("x-openwork-usage-state", "blocked");
  blocked.set("x-should-retry", "false");
  return blocked;
}
