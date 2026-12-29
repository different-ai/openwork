import { APICallError } from "@ai-sdk/provider";
import { OPENWORK_MODELS_ALLOWANCE_MESSAGE, openWorkModelsAllowanceErrorBody } from "@openwork/types/den/inference";
import { gatewayBase, gatewayQuotaBody, gatewayQuotaHeaders, gatewayQuotaResponse, isKeylessLimitResponse, isOpenWorkModelsAllowanceResponse, openWorkModelsBase, record } from "../gateway-quota.js";
import { KEYLESS_LIMIT_CODE, KEYLESS_LIMIT_MESSAGE, KEYLESS_MODELS_URL, KEYLESS_PROVIDER_ID } from "../keyless-provider.js";

type Fetch = (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;

function noRetryFetch<T>(base: URL, matches: (base: URL, url: URL, response: Response, signal?: AbortSignal) => Promise<T | null>, error: (url: URL, response: Response, match: T) => APICallError): Fetch {
  return async (input, init) => {
    const response = await globalThis.fetch(input, init);
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const match = await matches(base, url, response, init?.signal ?? (input instanceof Request ? input.signal : undefined));
    if (!match) return response;
    void response.body?.cancel().catch(() => undefined);
    throw error(url, response, match);
  };
}

export const OpenWorkGatewayQuota = async () => ({
  config: async (config: { provider?: Record<string, unknown> }) => {
    for (const [id, provider] of Object.entries(config.provider ?? {})) {
      if (!record(provider)) continue;
      const models = openWorkModelsBase(id, record(provider.options) ? provider.options.baseURL ?? provider.api : provider.api);
      if (models) {
        const options = record(provider.options) ? provider.options : {};
        if (options.fetch !== undefined) continue;
        options.fetch = noRetryFetch(models, isOpenWorkModelsAllowanceResponse, (url, response) => new APICallError({
          message: OPENWORK_MODELS_ALLOWANCE_MESSAGE,
          url: `${url.origin}${url.pathname}`,
          requestBodyValues: undefined,
          statusCode: response.status,
          responseHeaders: Object.fromEntries(response.headers),
          responseBody: JSON.stringify(openWorkModelsAllowanceErrorBody()),
          isRetryable: false,
        }));
        provider.options = options;
        continue;
      }
      if (!record(provider.options)) continue;
      const options = provider.options;
      if (id === KEYLESS_PROVIDER_ID && options.baseURL === KEYLESS_MODELS_URL && options.fetch === undefined) {
        options.fetch = noRetryFetch(new URL(KEYLESS_MODELS_URL), isKeylessLimitResponse, (url, response) => new APICallError({
          message: KEYLESS_LIMIT_MESSAGE,
          url: `${url.origin}${url.pathname}`,
          requestBodyValues: undefined,
          statusCode: response.status,
          responseBody: JSON.stringify({ error: { code: KEYLESS_LIMIT_CODE, message: KEYLESS_LIMIT_MESSAGE } }),
          isRetryable: false,
        }));
        continue;
      }
      const base = gatewayBase(id, options.baseURL);
      if (!base || options.fetch !== undefined) continue;
      options.fetch = noRetryFetch(base, gatewayQuotaResponse, (url, response, quota) => new APICallError({
        message: quota.message,
        url: `${url.origin}${url.pathname}`,
        requestBodyValues: undefined,
        statusCode: 429,
        responseHeaders: Object.fromEntries(gatewayQuotaHeaders(response.headers, quota)),
        responseBody: JSON.stringify(gatewayQuotaBody(quota, id)),
        isRetryable: false,
      }));
    }
  },
});
