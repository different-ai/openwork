import { personalProviderEndpoints, personalProviderFailure, type PersonalProviderTestInput, type PersonalProviderTestResult } from "@openwork/types/personal-provider-test";
import { providerKeyChecks } from "./provider-key-check.js";
import { externalFetch, loopbackFetch } from "./server-fetch.js";
import { isRecord } from "./workspace-kv-store.js";

type Request = (url: string, init: RequestInit) => Promise<Response>;

function nested(value: unknown, ...path: string[]): unknown {
  for (const field of path) {
    if (!isRecord(value)) return undefined;
    value = value[field];
  }
  return value;
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasReply(body: unknown): boolean {
  if (!isRecord(body) || body.error) return false;
  if (Array.isArray(body.choices)) return body.choices.some(choice => hasText(nested(choice, "message", "content")));
  if (Array.isArray(body.content)) return body.content.some(part => nested(part, "type") === "text" && hasText(nested(part, "text")));
  return Array.isArray(body.candidates) && body.candidates.some(candidate => {
    const parts = nested(candidate, "content", "parts");
    return Array.isArray(parts) && parts.some(part => !nested(part, "thought") && hasText(nested(part, "text")));
  });
}

async function missingFromCatalog(url: string, model: string, headers: Record<string, string>, send: Request, signal: AbortSignal) {
  try {
    const response = await send(url, { method: "GET", headers, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
    if (!response.ok) { await response.body?.cancel(); return false; }
    const catalog: unknown = await response.json();
    if (!isRecord(catalog) || !Array.isArray(catalog.data) || !catalog.data.length || catalog.has_more || catalog.next) return false;
    return catalog.data.every(item => isRecord(item) && typeof item.id === "string" && item.id !== model);
  } catch { return false; }
}

export async function testPersonalProvider(input: PersonalProviderTestInput, signal: AbortSignal, options: {
  fetch?: Request;
  readKey?: (provider: string) => Promise<string | null>;
  environment?: NodeJS.ProcessEnv;
} = {}): Promise<PersonalProviderTestResult> {
  const { provider, model } = input;
  const standard = personalProviderEndpoints.get(provider);
  const check = providerKeyChecks.get(provider);
  const configured = check?.baseUrlVariable && (options.environment ?? process.env)[check.baseUrlVariable]?.trim();
  const address = input.baseUrl ?? standard;
  if (!address || !URL.canParse(address) || (configured && !input.baseUrl)) return { outcome: "address" };
  const url = new URL(address);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) return { outcome: "address" };
  const base = url.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  const native = !input.baseUrl && standard === base;
  if (input.baseUrl && standard && !input.key && !(provider === "ollama" && local)) return { outcome: "need_key" };
  const send = options.fetch ?? (local ? loopbackFetch : externalFetch);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  let unlisted = false;
  try {
    const key = input.key || (native && check ? await options.readKey?.(provider) : null);
    if (!key && !local) return { outcome: "need_key" };
    const auth: Record<string, string> = key ? native && check ? check.headers(key) : { authorization: `Bearer ${key}` } : {};
    const headers = { ...auth, "content-type": "application/json", accept: "application/json" };
    if (native && check?.url.endsWith("/models") && new URL(check.url).origin === url.origin) {
      unlisted = await missingFromCatalog(check.url, model, headers, send, deadline);
    }
    deadline.throwIfAborted();
    const text = "Reply with OK.";
    const messages = [{ role: "user", content: text }];
    const [path, payload]: [string, Record<string, unknown>] = native && provider === "google"
      ? [`/models/${encodeURIComponent(model.replace(/^models\//, ""))}:generateContent`, { contents: [{ role: "user", parts: [{ text }] }], generationConfig: { maxOutputTokens: 64 } }]
      : native && provider === "anthropic"
        ? ["/messages", { model, messages, max_tokens: 64 }]
        : ["/chat/completions", { model, messages, ...(native && provider === "openai" ? { max_completion_tokens: 64 } : { max_tokens: 64 }) }];
    const response = await send(base + path, { method: "POST", headers, body: JSON.stringify(payload), redirect: "error", signal: deadline });
    const body: unknown = await response.json().catch(() => null);
    deadline.throwIfAborted();
    const outcome = response.ok ? hasReply(body) ? "working" : "no_reply" : personalProviderFailure(response.status, body);
    return { outcome, ...(unlisted ? { unlisted: true } : {}) };
  } catch {
    return { outcome: signal.aborted ? "cancelled" : "unreachable" };
  }
}
