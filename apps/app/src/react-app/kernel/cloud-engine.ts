import { DenApiError, resolveDenBaseUrls, resolveFetch, type DenSettings } from "@/app/lib/den";
import { desktopStreamFetch, hasDesktopStreamFetch } from "@/app/lib/desktop";
import { setV2ExternalEngine, type V2ExternalEngineOperations } from "@/app/lib/opencode-v2-adapter";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { createCloudEngineOperations, type CloudEngineDen } from "./cloud-engine-operations";

export const CLOUD_ENGINE_PATH = "/v1/cloud/chats/engine/opencode2";

const CLOUD_SCOPE_PREFIX = "cloud:";
const engineFetches = new Map<string, { fetch: typeof fetch; abort: AbortController; operations: V2ExternalEngineOperations | null }>();

export class CloudEngineStreamingUnavailableError extends Error {
  constructor() {
    super("Live Cloud chat events are not available over the Desktop Den connection.");
    this.name = "CloudEngineStreamingUnavailableError";
  }
}

async function requireEngineResponse(response: Response, signal?: AbortSignal | null): Promise<Response> {
  if (response.ok) return response;
  const payload: unknown = await response.json().catch(() => undefined);
  signal?.throwIfAborted();
  const body = payload && typeof payload === "object" ? payload : {};
  throw Object.assign(new DenApiError(
    response.status,
    "error" in body && typeof body.error === "string" ? body.error : "cloud_engine_request_failed",
    "message" in body && typeof body.message === "string" ? body.message : "The Cloud engine could not complete the request.",
  ), { response, ...("retryable" in body && typeof body.retryable === "boolean" ? { retryable: body.retryable } : {}) });
}

function engineBase(baseUrl: string): URL | null {
  try {
    const url = new URL(baseUrl, typeof window === "undefined" ? undefined : window.location.href);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) {
      return null;
    }
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url;
  } catch {
    return null;
  }
}

export function cloudEngineBaseUrl(settings: DenSettings): string {
  return `${resolveDenBaseUrls(settings).apiBaseUrl}${CLOUD_ENGINE_PATH}`;
}

export function cloudEngineScope(orgId: string): string {
  return `${CLOUD_SCOPE_PREFIX}${orgId}`;
}

export function isCloudEngineScope(value: unknown): value is `cloud:${string}` {
  return typeof value === "string" && value.startsWith(CLOUD_SCOPE_PREFIX) && value.length > CLOUD_SCOPE_PREFIX.length;
}

export function isCloudEngineBaseUrl(baseUrl: string): boolean {
  return engineBase(baseUrl)?.pathname.endsWith(CLOUD_ENGINE_PATH) ?? false;
}

export function registerCloudEngine(input: {
  baseUrl: string;
  orgId: string;
  token: string;
  isCurrent?: () => boolean;
  den?: CloudEngineDen;
}): () => void {
  const base = engineBase(input.baseUrl);
  if (!base?.pathname.endsWith(CLOUD_ENGINE_PATH)) throw new TypeError("Invalid cloud engine base URL.");
  const key = base.href;
  const { orgId, token, isCurrent, den } = input;
  const abort = new AbortController();
  let page = new AbortController();
  if (typeof window !== "undefined" && !isDesktopRuntime()) {
    window.addEventListener("pagehide", () => page.abort(), { signal: abort.signal });
    window.addEventListener("pageshow", () => {
      if (page.signal.aborted) page = new AbortController();
    }, { signal: abort.signal });
  }
  const assertActive = () => {
    if (engineFetches.get(key)?.fetch !== cloudFetch || isCurrent?.() === false) {
      throw new TypeError("Cloud engine registration is no longer active.");
    }
  };
  const cloudFetch: typeof fetch = async (request, init) => {
    assertActive();
    const source = request instanceof Request ? request : null;
    const url = new URL(source?.url ?? String(request), typeof window === "undefined" ? undefined : window.location.href);
    if (
      url.origin !== base.origin || url.protocol !== base.protocol || url.username || url.password ||
      !url.pathname.startsWith(`${base.pathname}/api/`) || /%2f|%5c/i.test(url.pathname)
    ) {
      throw new TypeError("Request is outside the cloud engine API.");
    }
    const headers = new Headers(init?.headers ?? source?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("x-openwork-org-id", orgId);
    const options: RequestInit = { ...init, headers, credentials: "omit", redirect: "error", cache: "no-store" };
    const acceptsEvents = headers.get("accept")?.split(",").some((mediaType) =>
      mediaType.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream");
    const signal = init?.signal === undefined ? source?.signal : init.signal;
    if (!acceptsEvents && (init?.method ?? source?.method ?? "GET").toUpperCase() !== "GET") {
      return requireEngineResponse(await resolveFetch(url.href)(source ?? url.href, options), signal);
    }
    const streamSignal = AbortSignal.any([abort.signal, page.signal, ...(signal ? [signal] : [])]);
    streamSignal.throwIfAborted();
    const streamOptions = { ...options, signal: streamSignal };
    if (!acceptsEvents) return requireEngineResponse(await resolveFetch(url.href)(source ?? url.href, streamOptions), streamSignal);
    if (isDesktopRuntime()) {
      if (hasDesktopStreamFetch()) return requireEngineResponse(await desktopStreamFetch(source ?? url.href, streamOptions), streamSignal);
      if (url.origin !== window.location.origin) throw new CloudEngineStreamingUnavailableError();
    }
    return requireEngineResponse(await globalThis.fetch(source ?? url.href, streamOptions), streamSignal);
  };
  const previous = engineFetches.get(key);
  engineFetches.set(key, {
    fetch: cloudFetch,
    abort,
    operations: den ? createCloudEngineOperations({ client: den, orgId, assertActive, baseUrl: key, cloudFetch }) : null,
  });
  previous?.abort.abort();
  return () => {
    if (engineFetches.get(key)?.fetch === cloudFetch) engineFetches.delete(key);
    abort.abort();
  };
}

export function cloudEngineFetchFor(baseUrl: string): typeof fetch | null {
  const base = engineBase(baseUrl);
  return base ? engineFetches.get(base.href)?.fetch ?? null : null;
}

export function cloudEngineOperationsFor(baseUrl: string): V2ExternalEngineOperations | null {
  const base = engineBase(baseUrl);
  return base ? engineFetches.get(base.href)?.operations ?? null : null;
}

setV2ExternalEngine({ matches: isCloudEngineBaseUrl, fetchFor: cloudEngineFetchFor, operationsFor: cloudEngineOperationsFor });
