import { PROVIDER_BUDGET_ERROR_CODE } from "@openwork/types/den/inference";
import { gatewayBase, gatewayQuotaBody, gatewayQuotaHeaders, gatewayQuotaResponse, record } from "../gateway-quota.js";

type HttpResponse = {
  model: { providerID: string };
  request: Request;
  response: Response;
};

type Context = {
  options: Record<string, unknown>;
  provider?: {
    get: (input: { providerID: string }) => Promise<{ settings?: { baseURL?: unknown } } | undefined>;
  };
  session: {
    hook: (
      name: "http.response",
      callback: (event: HttpResponse) => Promise<void>,
      options?: { providerID: string },
    ) => Promise<{ dispose: () => Promise<void> }>;
  };
};

async function preventQuotaRetry(event: HttpResponse, base: URL): Promise<void> {
  const quota = await gatewayQuotaResponse(base, new URL(event.request.url), event.response, event.request.signal);
  if (!quota) return;
  const response = event.response;
  const headers = gatewayQuotaHeaders(response.headers, quota);
  if (response.status === 200 || quota.code === PROVIDER_BUDGET_ERROR_CODE) {
    void response.body?.cancel().catch(() => undefined);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    event.response = new Response(JSON.stringify(gatewayQuotaBody(quota, event.model.providerID)), { status: 429, headers });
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
        const base = gatewayBase(id, current?.settings?.baseURL);
        if (base) await preventQuotaRetry(event, base);
      }));
    }
    return async () => {
      for (const registration of registrations) await registration.dispose();
    };
  },
};
