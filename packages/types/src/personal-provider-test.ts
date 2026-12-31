import { z } from "zod";

export const personalProviderEndpoints = new Map([
  ["openai", "https://api.openai.com/v1"],
  ["anthropic", "https://api.anthropic.com/v1"],
  ["google", "https://generativelanguage.googleapis.com/v1beta"],
  ["openrouter", "https://openrouter.ai/api/v1"],
  ["groq", "https://api.groq.com/openai/v1"],
  ["deepseek", "https://api.deepseek.com"],
  ["mistral", "https://api.mistral.ai/v1"],
  ["xai", "https://api.x.ai/v1"],
  ["opencode", "https://opencode.ai/zen/v1"],
  ["opencode-go", "https://opencode.ai/zen/go/v1"],
  ["ollama", "http://localhost:11434/v1"],
]);

export const personalProviderTestInput = z.object({
  provider: z.string().trim().min(1).max(160),
  model: z.string().trim().min(1).max(256),
  key: z.string().trim().min(1).max(8192).optional(),
  baseUrl: z.string().trim().min(1).max(2048).optional(),
}).strict();

export const personalProviderTestResult = z.object({
  outcome: z.enum(["working", "key", "credit", "access", "unreachable", "rate_limit", "cancelled", "no_reply", "rejected", "need_key", "address"]),
  unlisted: z.literal(true).optional(),
}).strict();

export type PersonalProviderTestInput = z.infer<typeof personalProviderTestInput>;
export type PersonalProviderTestResult = z.infer<typeof personalProviderTestResult>;
export type PersonalProviderTest = (input: PersonalProviderTestInput, signal: AbortSignal) => Promise<PersonalProviderTestResult>;

export function personalProviderFailure(status: number, body: unknown): PersonalProviderTestResult["outcome"] {
  const error = z.object({ error: z.unknown() }).safeParse(body).data?.error ?? body;
  const fields = z.object({ code: z.unknown().optional(), type: z.unknown().optional(), message: z.unknown().optional() }).safeParse(error).data;
  const detail = [fields?.code, fields?.type, fields?.message, error]
    .filter(value => typeof value === "string").join(" ");
  if (status >= 500 || status === 408) return "unreachable";
  if (status === 401 || /invalid_api_key|api_key_invalid|authentication_error|api key not valid/i.test(detail)) return "key";
  if (status === 402 || /insufficient[_ ](?:quota|credits?|balance)|credit balance is too low|billing_error|payment_required|credit_limit_exceeded/i.test(detail)) return "credit";
  if (status === 429) return "rate_limit";
  if (status === 403 || status === 410 || /model_not_found|model_not_available|\bmodel\b.{0,100}(?:not found|does not exist|no access)/i.test(detail)) return "access";
  return status === 404 ? "address" : "rejected";
}
