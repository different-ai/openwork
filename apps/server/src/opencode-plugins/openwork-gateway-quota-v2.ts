import { randomBytes } from "node:crypto";
import { transportMac } from "../provider-budget-transport.js";
import { PROVIDER_BUDGET_ERROR_CODE } from "@openwork/types/den/inference";
import { gatewayBase, gatewayQuotaBody, gatewayQuotaHeaders, gatewayQuotaResponse, readBoundedJson, record } from "../gateway-quota.js";

type Inference = {
  sessionID: string;
  model: { providerID: string; id: string };
};
type HttpRequest = Inference & { kind: string; request: Request; response?: Response };
type HttpResponse = HttpRequest & { response: Response };
type Hooks = {
  "http.response": HttpResponse;
  "http.request": HttpRequest;
  compaction: Inference & { messages: readonly { role: string }[] };
};

type Context = {
  options: Record<string, unknown>;
  provider?: {
    get: (input: { providerID: string }) => Promise<unknown>;
  };
  session: {
    hook: <K extends keyof Hooks>(
      name: K,
      callback: (event: Hooks[K]) => Promise<void>,
      options?: { providerID: string },
    ) => Promise<{ dispose: () => Promise<void> }>;
  };
};

async function registerGroqTokenLimit(session: Context["session"]) {
  const pending = new Map<string, { model: string; expires: number; emptyHistory: boolean }>();
  const provider = { providerID: "groq" };
  const rejected = await session.hook("http.response", async event => {
    if (event.kind !== "primary" || event.model.providerID !== provider.providerID || event.response.status !== 413) return;
    if (event.response.bodyUsed || event.response.body?.locked) return;
    const body = await readBoundedJson(event.response);
    if (!record(body) || !record(body.error) || body.error.code !== "rate_limit_exceeded") return;
    const oldest = pending.keys().next().value;
    if (pending.size >= 128 && oldest !== undefined) pending.delete(oldest);
    pending.set(event.sessionID, { model: event.model.id, expires: Date.now() + 15_000, emptyHistory: false });
  }, provider);
  const history = await session.hook("compaction", async event => {
    const failure = pending.get(event.sessionID);
    if (!failure) return;
    if (event.model.providerID !== provider.providerID || event.model.id !== failure.model
      || event.messages.length !== 1 || event.messages[0]?.role !== "user") {
      pending.delete(event.sessionID);
      return;
    }
    failure.emptyHistory = true;
  });
  const request = await session.hook("http.request", async event => {
    if (event.kind !== "primary" && event.kind !== "compaction") return;
    const failure = pending.get(event.sessionID);
    if (!failure) return;
    pending.delete(event.sessionID);
    if (event.kind !== "compaction" || !failure.emptyHistory || failure.expires <= Date.now() || event.response
      || event.model.providerID !== provider.providerID || event.model.id !== failure.model) return;
    event.response = Response.json({ error: {
      type: "tokens", code: "rate_limit_exceeded", message: "This request exceeds the Groq token limit.",
    } }, { status: 413 });
  });
  return [rejected, history, request];
}

function budgetTransport(event: HttpResponse, url: URL) {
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
    if (context.options.groq === true) registrations.push(...await registerGroqTokenLimit(context.session));
    return async () => {
      for (const registration of registrations) await registration.dispose();
    };
  },
};
