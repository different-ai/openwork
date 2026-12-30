import { isRecord } from "./workspace-kv-store.js";
import { ApiError } from "./errors.js";
import { externalFetch } from "./server-fetch.js";

type KeyCheck = {
  name: string;
  url: string;
  headers: (key: string) => Record<string, string>;
  rejected: (status: number, body: unknown) => boolean;
  baseUrlVariable?: string;
};

type KeyCheckInput = {
  provider: string;
  key: unknown;
  saveRefusedKey?: boolean;
  readBaseUrl: () => Promise<unknown>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  environment?: NodeJS.ProcessEnv;
  timeoutMs?: number;
};

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const errorOf = (body: unknown) => isRecord(body) && isRecord(body.error) ? body.error : {};
const invalidApiKey = (status: number, body: unknown) => status === 401 && errorOf(body).code === "invalid_api_key";
const authenticationError = (status: number, body: unknown) => status === 401 && errorOf(body).type === "authentication_error";

export const providerKeyChecks = new Map<string, KeyCheck>([
  ["openai", {
    name: "OpenAI", url: "https://api.openai.com/v1/models", headers: bearer, rejected: invalidApiKey, baseUrlVariable: "OPENAI_BASE_URL",
  }],
  ["anthropic", {
    name: "Anthropic", url: "https://api.anthropic.com/v1/models?limit=1", rejected: authenticationError, baseUrlVariable: "ANTHROPIC_BASE_URL",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
  }],
  ["google", {
    name: "Google", url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: (key) => ({ "x-goog-api-key": key }),
    rejected: (status, body) => {
      const { details } = errorOf(body);
      return status === 400 && Array.isArray(details) && details.some((detail) => isRecord(detail) && detail.reason === "API_KEY_INVALID");
    },
  }],
  ["openrouter", {
    name: "OpenRouter", url: "https://openrouter.ai/api/v1/key", headers: bearer,
    rejected: (status, body) => status === 401 && errorOf(body).code === 401,
  }],
  ["groq", { name: "Groq", url: "https://api.groq.com/openai/v1/models", headers: bearer, rejected: invalidApiKey }],
  ["deepseek", { name: "DeepSeek", url: "https://api.deepseek.com/models", headers: bearer, rejected: authenticationError }],
  ["mistral", {
    name: "Mistral", url: "https://api.mistral.ai/v1/models", headers: bearer,
    rejected: (status, body) => status === 401 && isRecord(body) && body.detail === "Invalid API Key",
  }],
  ["xai", {
    name: "xAI", url: "https://api.x.ai/v1/models", headers: bearer,
    rejected: (status, body) => status === 400 && isRecord(body) && typeof body.error === "string" && body.error.startsWith("Incorrect API key provided"),
  }],
  ["opencode", { name: "OpenCode Zen", url: "https://opencode.ai/zen/v1/models", headers: bearer, rejected: authenticationError }],
  ["opencode-go", { name: "OpenCode Go", url: "https://opencode.ai/zen/go/v1/models", headers: bearer, rejected: authenticationError }],
]);

function usesCheckedHost(baseUrl: unknown, check: KeyCheck): boolean {
  if (baseUrl === undefined || baseUrl === null) return true;
  return typeof baseUrl === "string" && URL.canParse(baseUrl) && new URL(baseUrl).origin === new URL(check.url).origin;
}

export async function assertProviderKeyAccepted(input: KeyCheckInput): Promise<void> {
  const check = providerKeyChecks.get(input.provider);
  const key = typeof input.key === "string" ? input.key.trim() : "";
  if (!check || !key) return;
  if (check.baseUrlVariable && (input.environment ?? process.env)[check.baseUrlVariable]?.trim()) return;
  let rejected = false;
  try {
    if (!usesCheckedHost(await input.readBaseUrl(), check)) return;
    const response = await (input.fetch ?? externalFetch)(check.url, {
      headers: { accept: "application/json", ...check.headers(key) },
      redirect: "error",
      signal: AbortSignal.timeout(input.timeoutMs ?? 5_000),
    });
    if (response.status === 400 || response.status === 401) rejected = check.rejected(response.status, await response.json());
    else await response.body?.cancel();
  } catch {
    return;
  }
  if (rejected && !input.saveRefusedKey) {
    throw new ApiError(422, "provider_key_rejected", `${check.name} didn’t accept this key. Copy the whole key and try again. It wasn’t saved.`);
  }
}
