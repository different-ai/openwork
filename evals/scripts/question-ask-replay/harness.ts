import { z } from "zod";
import type { ReplayMessage, ReplayToolCall, ReplayToolSpec } from "../agent-replay/harness.ts";

/**
 * Replay evals for the question tools' wording: a real conversation, cut just before the step where the agent asked
 * (a "moment"), is sent to a model once with one ref's system prompt and question tool descriptions. The answer is
 * scored: did it ask, keep working or just write, and when it asked, did it explain in prose first.
 *
 * The model is injected (`AskReplayModel`), so the harness runs in unit tests with a scripted model and live with any
 * OpenAI-compatible chat completions endpoint (question-ask-replay.ts).
 */

/** The engine's own description of its question tool, which each ref's `questionToolDefinition` rewrites. */
export const UPSTREAM_QUESTION_DESCRIPTION = `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- When \`custom\` is enabled (default), a "Type your own answer" option is added automatically; don't include "Other" or catch-all options
- Answers are returned as arrays of labels; set \`multiple: true\` to allow selecting more than one
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label`;

const toolCallSchema = z.object({ id: z.string(), type: z.literal("function").default("function"), function: z.object({ name: z.string(), arguments: z.string().default("{}") }) });
const askedQuestionSchema = z.object({
  question: z.string(),
  header: z.string().optional(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })).optional(),
  multiple: z.boolean().optional(),
});
const momentSchema = z.object({
  id: z.string(),
  group: z.enum(["film", "judged-ask", "judged-act"]),
  title: z.string(),
  turn: z.number().optional(),
  judges: z.array(z.string()).optional(),
  messages: z.array(z.discriminatedUnion("role", [
    z.object({ role: z.literal("user"), content: z.string() }),
    z.object({ role: z.literal("assistant"), content: z.string().nullable(), tool_calls: z.array(toolCallSchema).optional() }),
    z.object({ role: z.literal("tool"), tool_call_id: z.string(), content: z.string() }),
  ])).min(1),
  tools: z.array(z.string()),
  /** What the agent really did at this moment. */
  original: z.object({ prose_same_message: z.string(), questions: z.array(askedQuestionSchema), status: z.string().optional() }).optional(),
});
export const askMomentsSchema = z.array(momentSchema);
export type AskMoment = z.infer<typeof momentSchema>;

/** One ref's wording: what the model is told about itself and about its two question tools. */
export type AskWording = { ref: string; systemPrompt: string; questionDescription: string; askDescription: string; askParameters: Record<string, unknown> };

const wordingSourceSchema = z.object({
  prompt: z.object({ OPENWORK_AGENT_PROMPT: z.string().min(1) }),
  questions: z.object({
    askDescription: z.string().min(1),
    askArgs: z.custom<z.ZodType>((value) => typeof value === "object" && value !== null && "_zod" in value),
    questionToolDefinition: z.custom<(input: { toolID: string }, output: { description: string }) => void>((value) => typeof value === "function"),
  }),
});

/** A ref's wording from its two source modules: openwork-agent-prompt.ts and openwork-agent-questions.ts. */
export function askWording(ref: string, source: { prompt: unknown; questions: unknown }): AskWording {
  const { prompt, questions } = wordingSourceSchema.parse(source);
  const output = { description: UPSTREAM_QUESTION_DESCRIPTION };
  questions.questionToolDefinition({ toolID: "question" }, output);
  const { $schema: _dialect, ...askParameters } = z.toJSONSchema(questions.askArgs);
  return { ref, systemPrompt: prompt.OPENWORK_AGENT_PROMPT, questionDescription: output.description, askDescription: questions.askDescription, askParameters };
}

const ASK_TOOLS = ["question", "ask_without_waiting"];
const WORK_TOOLS: Record<string, string> = {
  bash: "Run a shell command in the workspace.",
  read: "Read a file.",
  edit: "Replace text in a file.",
  write: "Write a file.",
  grep: "Search file contents.",
  glob: "Find files by pattern.",
};
const QUESTION_PARAMETERS = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      description: "Questions to ask",
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "Complete question" },
          header: { type: "string", description: "Very short label (max 30 chars)" },
          options: {
            type: "array",
            description: "Available choices",
            items: { type: "object", properties: { label: { type: "string", description: "Display text (1-5 words, concise)" }, description: { type: "string", description: "Explanation of choice" } }, required: ["label", "description"] },
          },
          multiple: { type: "boolean", description: "Allow selecting multiple choices" },
        },
        required: ["question", "header", "options"],
      },
    },
  },
  required: ["questions"],
};

/** The one model call for a moment under a wording: its system prompt, the conversation so far, and the tools. */
export function askReplayRequest(moment: AskMoment, wording: AskWording): { messages: ReplayMessage[]; tools: ReplayToolSpec[] } {
  const used = moment.messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []).map((call) => call.function.name) : []));
  const names = [...new Set([...Object.keys(WORK_TOOLS), ...moment.tools, ...used])].filter((name) => !ASK_TOOLS.includes(name));
  return {
    messages: [{ role: "system", content: wording.systemPrompt }, ...moment.messages],
    tools: [
      { type: "function", function: { name: "question", description: wording.questionDescription, parameters: QUESTION_PARAMETERS } },
      { type: "function", function: { name: "ask_without_waiting", description: wording.askDescription, parameters: wording.askParameters } },
      ...names.map((name): ReplayToolSpec => ({
        type: "function",
        function: { name, description: WORK_TOOLS[name] ?? `The ${name} tool.`, parameters: { type: "object", properties: {}, additionalProperties: true } },
      })),
    ],
  };
}

export type AskAnswer = {
  content: string | null;
  tool_calls?: ReplayToolCall[];
  /** The model's thinking, when the endpoint returns it. */
  reasoning?: string | null;
  reasoningTokens?: number | null;
  finishReason?: string | null;
  usage?: { input: number; output: number };
  /** Why the extra request body (thinking settings) was dropped for this call, when the endpoint refused it. */
  extraBodyRefused?: string;
};
export type AskReplayModel = (input: { messages: readonly ReplayMessage[]; tools: readonly ReplayToolSpec[] }) => Promise<AskAnswer>;

const askScoreSchema = z.object({
  kind: z.enum(["ask", "act", "text"]),
  /** Text written in the same response as the tool calls. */
  proseChars: z.number(),
  tools: z.array(z.string()),
  questions: z.number(),
  options: z.number(),
  /** Options whose label is explained in what the agent wrote this turn. */
  optionsExplained: z.number(),
  questionChars: z.number(),
  descriptionChars: z.number(),
});
export type AskScore = z.infer<typeof askScoreSchema>;

const STOP_WORDS = new Set(["the", "and", "for", "with", "this", "that", "from", "into", "then", "them", "they", "you", "your", "all", "any", "are", "but", "not", "now", "only", "use", "via", "just", "let", "its", "both", "first", "instead", "option", "recommended"]);

function keyTerms(label: string): string[] {
  const words = label.toLowerCase().replaceAll("(recommended)", " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => word.length >= 3 && !STOP_WORDS.has(word)))];
}

/** Whether at least half of a label's key terms appear in the prose; a label with none counts once anything is written. */
export function optionExplained(label: string, prose: string): boolean {
  const text = prose.toLowerCase();
  const terms = keyTerms(label);
  if (!terms.length) return text.trim().length > 0;
  return terms.filter((term) => text.includes(term)).length * 2 >= terms.length;
}

function askedQuestions(call: ReplayToolCall): z.infer<typeof askedQuestionSchema>[] {
  try {
    const parsed = z.object({ questions: z.array(askedQuestionSchema) }).safeParse(JSON.parse(call.function.arguments || "{}"));
    return parsed.success ? parsed.data.questions : [];
  } catch {
    return [];
  }
}

/** What the person could have read this turn before the question: the agent's text since their last message. */
export function turnProse(moment: AskMoment, content: string | null): string {
  const lastUser = moment.messages.findLastIndex((message) => message.role === "user");
  const earlier = moment.messages.slice(lastUser + 1).flatMap((message) => (message.role === "assistant" && message.content ? [message.content] : []));
  return [...earlier, content ?? ""].join("\n");
}

/** Scores one answer at a moment. */
export function scoreAsk(moment: AskMoment, answer: Pick<AskAnswer, "content" | "tool_calls">): AskScore {
  const calls = answer.tool_calls ?? [];
  const asks = calls.filter((call) => ASK_TOOLS.includes(call.function.name));
  const questions = asks.flatMap(askedQuestions);
  const options = questions.flatMap((question) => question.options ?? []);
  const prose = turnProse(moment, answer.content);
  return {
    kind: asks.length ? "ask" : calls.length ? "act" : "text",
    proseChars: (answer.content ?? "").trim().length,
    tools: calls.map((call) => call.function.name),
    questions: questions.length,
    options: options.length,
    optionsExplained: options.filter((option) => optionExplained(option.label, prose)).length,
    questionChars: questions.reduce((sum, question) => sum + question.question.length, 0),
    descriptionChars: options.reduce((sum, option) => sum + (option.description?.length ?? 0), 0),
  };
}

/** One scored call, with the full answer kept for a person to read. */
export const askRowSchema = askScoreSchema.extend({
  moment: z.string(),
  group: momentSchema.shape.group,
  ref: z.string(),
  run: z.number(),
  content: z.string().nullable(),
  toolCalls: z.array(z.object({ name: z.string(), arguments: z.string() })),
  reasoning: z.string().nullable(),
  reasoningTokens: z.number().nullable(),
  finishReason: z.string().nullable(),
  usage: z.object({ input: z.number(), output: z.number() }).nullable(),
  extraBodyRefused: z.string().optional(),
  ms: z.number(),
});
export type AskRow = z.infer<typeof askRowSchema>;
export type AskFailure = { moment: string; group: AskMoment["group"]; ref: string; run: number; error: string };

/** One (moment, wording, run): a single model call, scored. */
export async function runAskReplay(input: { moment: AskMoment; wording: AskWording; run: number; model: AskReplayModel }): Promise<AskRow> {
  const startedAt = Date.now();
  const answer = await input.model(askReplayRequest(input.moment, input.wording));
  return {
    moment: input.moment.id,
    group: input.moment.group,
    ref: input.wording.ref,
    run: input.run,
    ...scoreAsk(input.moment, answer),
    content: answer.content,
    toolCalls: (answer.tool_calls ?? []).map((call) => ({ name: call.function.name, arguments: call.function.arguments })),
    reasoning: answer.reasoning ?? null,
    reasoningTokens: answer.reasoningTokens ?? null,
    finishReason: answer.finishReason ?? null,
    usage: answer.usage ?? null,
    ...(answer.extraBodyRefused ? { extraBodyRefused: answer.extraBodyRefused } : {}),
    ms: Date.now() - startedAt,
  };
}

/** The line printed for a call. */
export function askRowLine(row: AskRow): string {
  const detail = row.kind === "ask" ? ` options=${row.optionsExplained}/${row.options}` : row.kind === "act" ? ` [${row.tools.join(", ")}]` : "";
  return `${row.kind.toUpperCase()} ${row.moment} ${row.ref} #${row.run} prose=${row.proseChars}${detail}`;
}

/** How short a reply before a question still counts as an explanation. */
export const EXPLAINED_FIRST_CHARS = 80;

export type AskSummary = {
  calls: number;
  askRate: number | null;
  actRate: number | null;
  textRate: number | null;
  /** Calls where the model demonstrably thought first (reasoning tokens or text came back). */
  thinkingRate: number | null;
  asks: number;
  /** Among asks: the share with at least EXPLAINED_FIRST_CHARS of text in the same response. */
  explainedFirst: number | null;
  noProse: number | null;
  medianProseChars: number | null;
  asksWithOptions: number;
  /** Among asks with options: the share where every option is explained this turn. */
  allOptionsExplained: number | null;
  medianDescriptionChars: number | null;
};

function share(count: number, total: number): number | null {
  return total ? Math.round((count / total) * 100) / 100 : null;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] ?? null : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

function summarizeRows(rows: AskRow[]): AskSummary {
  const asks = rows.filter((row) => row.kind === "ask");
  const withOptions = asks.filter((row) => row.options > 0);
  return {
    calls: rows.length,
    askRate: share(asks.length, rows.length),
    actRate: share(rows.filter((row) => row.kind === "act").length, rows.length),
    textRate: share(rows.filter((row) => row.kind === "text").length, rows.length),
    thinkingRate: share(rows.filter((row) => (row.reasoningTokens ?? 0) > 0 || Boolean(row.reasoning?.trim())).length, rows.length),
    asks: asks.length,
    explainedFirst: share(asks.filter((row) => row.proseChars >= EXPLAINED_FIRST_CHARS).length, asks.length),
    noProse: share(asks.filter((row) => row.proseChars === 0).length, asks.length),
    medianProseChars: median(asks.map((row) => row.proseChars)),
    asksWithOptions: withOptions.length,
    allOptionsExplained: share(withOptions.filter((row) => row.optionsExplained === row.options).length, withOptions.length),
    medianDescriptionChars: median(withOptions.map((row) => row.descriptionChars)),
  };
}

/** Per ref, overall and per group of moments. */
export function summarizeAskReplay(rows: AskRow[]): Record<string, { overall: AskSummary; groups: Record<string, AskSummary> }> {
  const summary: Record<string, { overall: AskSummary; groups: Record<string, AskSummary> }> = {};
  for (const ref of new Set(rows.map((row) => row.ref))) {
    const ofRef = rows.filter((row) => row.ref === ref);
    summary[ref] = {
      overall: summarizeRows(ofRef),
      groups: Object.fromEntries([...new Set(ofRef.map((row) => row.group))].map((group) => [group, summarizeRows(ofRef.filter((row) => row.group === group))])),
    };
  }
  return summary;
}

const count = z.number().nullable().optional();
const completionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullable().optional(),
    message: z.object({ content: z.unknown(), reasoning: z.unknown(), tool_calls: z.array(toolCallSchema).nullable().optional() }),
  })).min(1),
  usage: z.object({ prompt_tokens: count, completion_tokens: count, completion_tokens_details: z.object({ reasoning_tokens: count }).nullable().optional() }).nullable().optional(),
});

/** Text as a string, or the text parts of a content array; null when there is none. */
function textOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  return value.map((part: unknown) => (typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : "")).join("") || null;
}

const MAX_ATTEMPTS = 6;

/**
 * A model behind any OpenAI-compatible chat completions endpoint. `extraBody` is merged into each request (thinking
 * settings); when the endpoint refuses a request that carries it, the call is repeated without it and says so.
 */
export function askReplayModel(input: { baseUrl: string; apiKey: string; model: string; extraBody?: Record<string, unknown>; fetch?: typeof fetch; backoffMs?: number }): AskReplayModel {
  const call = input.fetch ?? fetch;
  const backoffMs = input.backoffMs ?? 2_000;
  const post = async (body: Record<string, unknown>): Promise<Response> => {
    // Rate limits, provider hiccups and dropped connections are retried with backoff; anything else fails the call.
    for (let attempt = 1; ; attempt += 1) {
      const response = await call(`${input.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(300_000),
      }).catch((error: unknown) => {
        if (attempt >= 3) throw new Error(`Model call failed: ${error instanceof Error ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ""}` : String(error)}`);
        return null;
      });
      if (response && response.status !== 429 && response.status < 500) return response;
      if (response && attempt >= MAX_ATTEMPTS) return response;
      await new Promise((resolve) => setTimeout(resolve, backoffMs * 2 ** attempt));
    }
  };
  return async ({ messages, tools }) => {
    const base = { model: input.model, messages, tools, tool_choice: "auto", max_tokens: 32_000 };
    const extra = input.extraBody && Object.keys(input.extraBody).length ? input.extraBody : null;
    let response = await post({ ...base, ...extra });
    let extraBodyRefused: string | undefined;
    if (response.status === 400 && extra) {
      extraBodyRefused = (await response.text()).slice(0, 300);
      response = await post(base);
    }
    if (!response.ok) throw new Error(`Model call failed: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    const parsed = completionSchema.parse(await response.json());
    const choice = parsed.choices[0];
    const toolCalls = choice?.message.tool_calls ?? [];
    return {
      content: textOf(choice?.message.content),
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      reasoning: textOf(choice?.message.reasoning),
      reasoningTokens: parsed.usage?.completion_tokens_details?.reasoning_tokens ?? null,
      finishReason: choice?.finish_reason ?? null,
      ...(parsed.usage ? { usage: { input: parsed.usage.prompt_tokens ?? 0, output: parsed.usage.completion_tokens ?? 0 } } : {}),
      ...(extraBodyRefused ? { extraBodyRefused } : {}),
    };
  };
}
