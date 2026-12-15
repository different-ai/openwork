import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PROVIDER_BUDGET_ERROR_CODE } from "@openwork/types/den/inference";
import { gatewayBase, gatewayQuotaBody, gatewayQuotaHeaders, gatewayQuotaResponse, record } from "../gateway-quota.js";

type HttpResponse = {
  sessionID: string;
  model: { providerID: string };
  request: Request;
  response: Response;
};

type Context = {
  options: Record<string, unknown>;
  provider?: {
    get: (input: { providerID: string }) => Promise<unknown>;
  };
  session: {
    hook: (
      name: "http.response",
      callback: (event: HttpResponse) => Promise<void>,
      options?: { providerID: string },
    ) => Promise<{ dispose: () => Promise<void> }>;
  };
};

function transportMac(key: string, sessionId: string, providerId: string, url: string, nonce: string) {
  return createHmac("sha256", key).update(JSON.stringify(["provider-budget-v2", sessionId, providerId, url, nonce])).digest("hex");
}

export function verifyBudgetTransport(key: string, origin: string, sessionId: string, receipt: unknown) {
  if (!record(receipt) || typeof receipt.providerId !== "string" || !/^ipr_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(receipt.providerId)
    || typeof receipt.url !== "string" || receipt.url.length > 1024 || typeof receipt.mac !== "string" || !/^[a-f0-9]{64}$/.test(receipt.mac)
    || typeof receipt.nonce !== "string" || !/^[a-f0-9]{24}$/.test(receipt.nonce)) return null;
  const route = `${origin}/api/v1/providers/${receipt.providerId}`;
  if (!receipt.url.startsWith(`${route}/`) || !/^[a-zA-Z0-9._~:/-]+$/.test(receipt.url)) return null;
  const expected = transportMac(key, sessionId, receipt.providerId, receipt.url, receipt.nonce);
  return timingSafeEqual(Buffer.from(receipt.mac), Buffer.from(expected)) ? { route, url: receipt.url } : null;
}

function budgetTransport(event: HttpResponse, url: URL) {
  // Native V2 keeps the response body but drops URL and headers. Attest the
  // validated response using the current, identity-bound bridge credential.
  if (!/^ses_[A-Za-z0-9_-]+$/.test(event.sessionID) || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
    || url.username || url.password || event.response.headers.has("retry-after")) return undefined;
  const headers = event.request.headers;
  const keys = [headers.get("authorization")?.replace(/^Bearer /i, ""), headers.get("x-api-key"), headers.get("api-key"),
    headers.get("x-goog-api-key"), url.searchParams.get("key")].filter((item): item is string => typeof item === "string");
  const key = keys[0];
  if (!key || !/^ow_local_[a-f0-9]{64}$/.test(key) || keys.some(item => item !== key)) return undefined;
  const providerId = event.model.providerID;
  const target = `${url.origin}${url.pathname}`;
  const nonce = randomBytes(12).toString("hex");
  return { providerId, url: target, nonce, mac: transportMac(key, event.sessionID, providerId, target, nonce) };
}

async function preventQuotaRetry(event: HttpResponse, base: URL): Promise<void> {
  const url = new URL(event.request.url);
  const quota = await gatewayQuotaResponse(base, url, event.response, event.request.signal);
  if (!quota) return;
  const response = event.response;
  const headers = gatewayQuotaHeaders(response.headers, quota);
  if (response.status === 200 || quota.code === PROVIDER_BUDGET_ERROR_CODE) {
    void response.body?.cancel().catch(() => undefined);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    const transport = quota.code === PROVIDER_BUDGET_ERROR_CODE ? budgetTransport(event, url) : undefined;
    event.response = new Response(JSON.stringify({ ...gatewayQuotaBody(quota, event.model.providerID), ...(transport ? { openwork_transport: transport } : {}) }), { status: 429, headers });
  } else {
    event.response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

export default {
  id: "openwork.gateway-quota",
  setup: async (context: Context) => {
    const providers = record(context.options.providers) ? context.options.providers : {};
    const registrations: { dispose: () => Promise<void> }[] = [];
    for (const [id, baseURL] of Object.entries(providers)) {
      const base = gatewayBase(id, baseURL);
      if (!base) continue;
      registrations.push(await context.session.hook("http.response", async (event) => {
        if (event.model.providerID === id) await preventQuotaRetry(event, base);
      }, { providerID: id }));
    }
    if (context.options.liveProviders === true && context.provider) {
      const provider = context.provider;
      registrations.push(await context.session.hook("http.response", async event => {
        const id = event.model.providerID;
        if (!/^ipr_[a-z0-9]+$/.test(id) || Object.hasOwn(providers, id)) return;
        const current = await provider.get({ providerID: id }).catch(() => undefined);
        const data = record(current) && record(current.data) ? current.data : current;
        const info = record(data) && record(data.info) ? data.info : data;
        const base = gatewayBase(id, record(info) && record(info.settings) ? info.settings.baseURL : undefined);
        if (base) await preventQuotaRetry(event, base);
      }));
    }
    return async () => {
      for (const registration of registrations) await registration.dispose();
    };
  },
};
