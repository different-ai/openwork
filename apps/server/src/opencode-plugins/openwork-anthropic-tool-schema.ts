import { sanitizeAnthropicBody } from "@openwork/agent-rules/models/anthropic-tool-schema";

function hasAnthropicVersionHeader(headers: RequestInit["headers"]): boolean {
  if (!headers) return false;
  if (headers instanceof Headers) return headers.has("anthropic-version");
  if (Array.isArray(headers)) return headers.some((entry) => entry[0]?.toLowerCase() === "anthropic-version");
  return Object.keys(headers).some((name) => name.toLowerCase() === "anthropic-version");
}

let installed = false;

function installAnthropicFetchPatch(): void {
  if (installed) return;
  installed = true;
  const base = globalThis.fetch;
  const patched = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    if (init && typeof init.body === "string" && hasAnthropicVersionHeader(init.headers)) {
      const sanitized = sanitizeAnthropicBody(init.body);
      if (sanitized !== null) return base(input, { ...init, body: sanitized });
    }
    return base(input, init);
  };
  globalThis.fetch = Object.assign(patched, base);
}

export const OpenWorkAnthropicToolSchema = async () => {
  installAnthropicFetchPatch();
  return {};
};
