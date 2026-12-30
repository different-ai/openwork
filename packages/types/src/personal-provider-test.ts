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
