import { useMemo, type RefObject } from "react";
import type { UIMessage } from "ai";
import type { ThreadStatus } from "@/lib/messages";
import { useControlAction, type OpenworkControlAction } from "@/react-app/shell/control/control-provider";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { interruptedTaskRecoveryPrompt, presentOpencodeSessionError } from "@/react-app/domains/session/sync/session-error";
import type { SessionErrorCardError } from "./session-error-card";
import { setThemeMode } from "@/app/theme";
import { MERMAID_LIMITS } from "@/components/markdown/mermaid";
import { createSessionErrorUIMessage } from "@/react-app/domains/session/sync/usechat-adapter";
import { createFailureScenarioEvalMessages, createLiveFailureEvalMessages, FAILURE_SCENARIOS, isFailureScenario, LIVE_FAILURE_STEPS } from "./failure-scenario-eval-messages";

const MARKDOWN_PRIMITIVE_EVAL_TEXT = `# Markdown proof heading

This shared renderer keeps **bold proof text**, inline \`renderMarkdownHtml\`, and [OpenWork link](https://openworklabs.com) readable in one message.

\`\`\`ts
const pipeline = "shared markdown primitive";
console.log(pipeline);
\`\`\`

\`\`\`mermaid
flowchart LR
  InlineStart[Inline Mermaid Start] --> InlineFinish[Inline Mermaid Finish]
\`\`\`

Search token: markdown-primitive-highlight.`;
const MARKDOWN_MATH_EVAL_STAGES = [
  `# Schrodinger proof heading

The time-independent form is $E\\psi = \\hat{H}\\psi$, and models often write the
same inline math as \\(i\\hbar \\frac{\\partial}{\\partial t}\\Psi\\) instead.`,
  `$$
\\hat{H} = -\\frac{\\hbar^2}{2m}\\nabla^2 + V(\\mathbf{r})
$$

The quadratic formula arrives as display math too:

\\[
x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}
\\]`,
  `Malformed input like $\\frac{1}{$ must not break this paragraph, and prices such
as $5 and $10 stay plain text.`,
];

function createMarkdownPrimitiveEvalMessages(sessionId: string, text?: string) {
  const userMessageId = `${sessionId}:eval-markdown-user`;
  const assistantMessageId = `${sessionId}:eval-markdown-assistant`;
  const guardedDiagram = [
    "flowchart TD",
    ...Array.from({ length: MERMAID_LIMITS.maxNodes + 1 }, (_, index) => `Guard${index}[Guard node ${index}]`),
  ].join("\n");
  const proofText = `${MARKDOWN_PRIMITIVE_EVAL_TEXT}

\`\`\`mermaid
flowchart LR
  Remote[No remote resources] --> Safe[Sanitized SVG]
  click Remote "https://example.com/redirect"
\`\`\`

\`\`\`mermaid
not-a-mermaid-diagram
\`\`\`

\`\`\`mermaid
${guardedDiagram}
\`\`\``;
  const messages: UIMessage[] = [
    {
      id: userMessageId,
      role: "user",
      parts: [{ type: "text", text: "Show the Markdown primitive proof message." }],
      metadata: { opencode: { created: Date.now() } },
    },
    {
      id: assistantMessageId,
      role: "assistant",
      parts: [{ type: "text", text: text ?? proofText }],
      metadata: { opencode: { created: Date.now() + 1 } },
    },
  ];

  return { messages, assistantMessageId };
}

function createMarkdownMathEvalMessages(sessionId: string, stage: number) {
  const assistantMessageId = `${sessionId}:eval-math-assistant`;
  const text = MARKDOWN_MATH_EVAL_STAGES.slice(0, Math.max(1, Math.min(stage, MARKDOWN_MATH_EVAL_STAGES.length)))
    .join("\n\n");
  const messages: UIMessage[] = [
    {
      id: `${sessionId}:eval-math-user`,
      role: "user",
      parts: [{ type: "text", text: "Show the LaTeX math proof message." }],
      metadata: { opencode: { created: Date.now() } },
    },
    {
      id: assistantMessageId,
      role: "assistant",
      parts: [{ type: "text", text }],
      metadata: { opencode: { created: Date.now() + 1 } },
    },
  ];

  return { messages, assistantMessageId };
}

function createChatTranscriptEvalMessages(sessionId: string) {
  const now = Date.now();
  const messages: UIMessage[] = [
    {
      id: `${sessionId}:eval-transcript-user`,
      role: "user",
      parts: [{
        type: "text",
        text: "Plan tomorrow around my calendar and check https://linear.app for open issues.",
      }],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-transcript-assistant`,
      role: "assistant",
      parts: [
        {
          type: "reasoning",
          text: "**Planning approach**\n\nCalendar first, then open issues, then draft the plan.",
          state: "done",
        },
        {
          type: "dynamic-tool",
          toolName: "openwork-cloud_execute_capability",
          toolCallId: "eval-transcript-capability",
          state: "output-available",
          input: { name: "getCapabilitiesGoogleWorkspaceCalendarEvents", body: {} },
          output: JSON.stringify({ events: 3 }),
        },
        {
          type: "dynamic-tool",
          toolName: "bash",
          toolCallId: "eval-transcript-bash-1",
          state: "output-available",
          input: { command: "git status --short", description: "Check repo state" },
          output: "",
        },
        {
          type: "dynamic-tool",
          toolName: "bash",
          toolCallId: "eval-transcript-bash-2",
          state: "output-available",
          input: { command: "pnpm typecheck", description: "Typecheck the app" },
          output: "",
        },
        {
          type: "dynamic-tool",
          toolName: "edit",
          toolCallId: "eval-transcript-edit-1",
          state: "output-available",
          input: { filePath: "/tmp/openwork-eval/plan-tomorrow.md", oldString: "", newString: "" },
          output: "",
        },
        {
          type: "dynamic-tool",
          toolName: "read",
          toolCallId: "eval-transcript-read-1",
          state: "output-available",
          input: { filePath: "/tmp/openwork-eval/meeting-notes.md" },
          output: "",
        },
        {
          type: "dynamic-tool",
          toolName: "granola_ask_about_meetings",
          toolCallId: "eval-transcript-failed",
          state: "output-error",
          input: { body: { query: "What did we decide about pricing?" } },
          errorText: "unauthorized",
        },
        {
          type: "text",
          text: "Your plan is drafted — details in [OpenWork](https://openworklabs.com). Search token: chat-transcript-proof.",
        },
      ],
      metadata: { opencode: { created: now + 1, completed: now + 95_001 } },
    },
  ];

  return { messages };
}

function createTextActivityEvalMessages(sessionId: string): UIMessage[] {
  const now = Date.now();
  return [
    {
      id: `${sessionId}:eval-text-activity-user`,
      role: "user",
      parts: [{ type: "text", text: "Check my notes, add a summary, fix the pricing line and tell me who is in the organization." }],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-text-activity-assistant`,
      role: "assistant",
      parts: [
        {
          type: "reasoning",
          text: "**Plan**\n\nRead the brief, summarise it, then fix the pricing line.",
          state: "done",
          providerMetadata: { opencode: { partId: "eval-text-activity-thought", time: { start: now + 1, end: now + 12_001 } } },
        },
        { type: "dynamic-tool", toolName: "bash", toolCallId: "eval-text-activity-ls", state: "output-available",
          input: { command: "ls -1 notes", description: "list the notes folder" }, output: "brief.md\nsummary.md\n" },
        { type: "dynamic-tool", toolName: "read", toolCallId: "eval-text-activity-read", state: "output-available",
          input: { filePath: "/tmp/openwork-eval/notes/brief.md" }, output: "" },
        { type: "dynamic-tool", toolName: "grep", toolCallId: "eval-text-activity-grep", state: "output-available",
          input: { pattern: "pricing", path: "notes" }, output: "" },
        { type: "dynamic-tool", toolName: "bash", toolCallId: "eval-text-activity-gh", state: "output-available",
          input: { command: "gh pr view 5212 --repo different-ai/openwork --json title,state,mergeable", description: "check the pull request" },
          output: "{\n  \"mergeable\": \"MERGEABLE\",\n  \"state\": \"OPEN\",\n  \"title\": \"feat(server): add openwork-server web self-host command\"\n}" },
        { type: "dynamic-tool", toolName: "write", toolCallId: "eval-text-activity-write", state: "output-available",
          input: { filePath: "/tmp/openwork-eval/notes/summary.md", content: "# Summary\n\n- Lead with pricing.\n- Keep it short.\n" }, output: "" },
        { type: "dynamic-tool", toolName: "edit", toolCallId: "eval-text-activity-edit", state: "output-available",
          input: { filePath: "/tmp/openwork-eval/notes/brief.md", oldString: "Introduce the old pricing.", newString: "Introduce the new pricing.\nMention the annual plan." }, output: "" },
        { type: "dynamic-tool", toolName: "bash", toolCallId: "eval-text-activity-fail", state: "output-error",
          input: { command: "infisical export --env dev --path /pricing", description: "export pricing secrets from Infisical" },
          errorText: "error: you must be logged in to run this command. Run infisical login first." },
        { type: "dynamic-tool", toolName: "openwork-cloud_execute_capability", toolCallId: "eval-text-activity-capability", state: "output-available",
          input: { name: "getOrg" }, output: JSON.stringify({ members: 2 }) },
        { type: "text", text: "Your notes are summarised and the pricing line is fixed. PR opened: [#5212 feat(server): add openwork-server web self-host command](https://github.com/different-ai/openwork/pull/5212)." },
      ],
      metadata: { opencode: { created: now + 1, completed: now + 95_001 } },
    },
  ];
}

function createConnectorToolCallEvalMessages(sessionId: string): UIMessage[] {
  const now = Date.now();
  return [
    {
      id: `${sessionId}:eval-connector-user`,
      role: "user",
      parts: [{ type: "text", text: "Check my next Google Workspace calendar event." }],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-connector-assistant`,
      role: "assistant",
      parts: [{
        type: "dynamic-tool",
        toolName: "openwork-cloud_execute_capability",
        toolCallId: "eval-connector-google-workspace",
        state: "output-available",
        input: { name: "getCapabilitiesGoogleWorkspaceCalendarEvents", body: {} },
        output: JSON.stringify({ events: 1 }),
      }],
      metadata: { opencode: { created: now + 1, completed: now + 2_000 } },
    },
  ];
}

function createSessionLifecycleEvalMessages(sessionId: string): UIMessage[] {
  const now = Date.now();
  return [
    {
      id: `${sessionId}:eval-lifecycle-user`,
      role: "user",
      parts: [{ type: "text", text: "Inspect the repository state." }],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-lifecycle-assistant`,
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "bash",
          toolCallId: "eval-lifecycle-bash",
          state: "input-streaming",
          input: { command: "git status --short --branch", description: "Check repository state" },
        },
        {
          type: "dynamic-tool",
          toolName: "read",
          toolCallId: "eval-lifecycle-read",
          state: "input-streaming",
          input: { filePath: "/tmp/openwork-eval/brief.md" },
        },
      ],
      metadata: { opencode: { created: now + 1 } },
    },
  ];
}

const SESSION_ERROR_EVAL_PAYLOAD = {
  name: "APIError",
  data: {
    message: "Rate limit reached for claude-sonnet-4-5 on requests per minute (RPM): Limit 50, Used 50. Please try again in 1.2s.",
    statusCode: 429,
    providerID: "anthropic",
    code: "rate_limit_error",
    retries: 3,
    responseBody: JSON.stringify({
      type: "error",
      error: { type: "rate_limit_error", message: "Rate limit reached for claude-sonnet-4-5 on requests per minute (RPM)." },
      request_id: "req_01JZK4W9N7X2Q8M3V5T6B1C0DE",
    }),
  },
};

function createSessionErrorEvalMessages(sessionId: string, error: unknown = SESSION_ERROR_EVAL_PAYLOAD): UIMessage[] {
  const now = Date.now();
  const turnId = `${sessionId}:eval-session-error-assistant`;
  return [
    {
      id: `${sessionId}:eval-session-error-user`,
      role: "user",
      parts: [{ type: "text", text: "Summarize the open pull requests." }],
      metadata: { opencode: { created: now } },
    },
    {
      id: turnId,
      role: "assistant",
      parts: [{ type: "text", text: "Looking at the repository now." }],
      metadata: { opencode: { created: now + 1, completed: now + 900 } },
    },
    createSessionErrorUIMessage(turnId, presentOpencodeSessionError(error), { created: now + 1_000 }),
  ];
}

function createSubagentActivityEvalMessages(sessionId: string, childSessionId?: string, withFollowup = false): UIMessage[] {
  const now = Date.now();
  const messages: UIMessage[] = [
    {
      id: `${sessionId}:eval-subagent-user`,
      role: "user",
      parts: [{ type: "text", text: "Build an isolated Azure reproduction." }],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-subagent-assistant`,
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "task",
          toolCallId: "eval-subagent-activity",
          state: "input-streaming",
          input: {
            description: "Build isolated Azure repro",
            prompt: "Reproduce the Azure failure in isolation.",
            subagent_type: "executor-deep",
          },
          ...(childSessionId ? { callProviderMetadata: { openwork: { childSessionId } } } : {}),
        },
      ],
      metadata: { opencode: { created: now + 1 } },
    },
  ];
  if (withFollowup) {
    messages.push({
      id: `${sessionId}:eval-subagent-followup`,
      role: "user",
      parts: [{ type: "text", text: "What is the update?" }],
      metadata: { opencode: { created: now + 2 } },
    });
  }
  return messages;
}

type SubagentTrackerEvalAgent = {
  agent: string;
  description: string;
  state: "working" | "permission" | "question" | "done" | "error" | "stopped";
  childSessionId: string;
};

const SUBAGENT_TRACKER_EVAL_SCENARIOS = ["one", "mixed", "permission", "question", "done"] as const;
type SubagentTrackerEvalScenario = (typeof SUBAGENT_TRACKER_EVAL_SCENARIOS)[number];

function isSubagentTrackerEvalScenario(value: unknown): value is SubagentTrackerEvalScenario {
  return SUBAGENT_TRACKER_EVAL_SCENARIOS.some((scenario) => scenario === value);
}

function subagentTrackerEvalAgents(sessionId: string, scenario: SubagentTrackerEvalScenario, permissionChildSessionId?: string): SubagentTrackerEvalAgent[] {
  const child = (name: string) => `${sessionId}:eval-agent-${name}`;
  const explore = { agent: "explore", description: "Map the billing service", state: "working" as const, childSessionId: child("explore") };
  if (scenario === "one") return [explore];
  if (scenario === "mixed") {
    return [
      explore,
      { agent: "general", description: "Summarize last week's incidents", state: "done", childSessionId: child("general") },
      { agent: "test-runner", description: "Run the invoice test suite", state: "error", childSessionId: child("tests") },
      { agent: "docs-writer", description: "Draft the migration notes", state: "stopped", childSessionId: child("docs") },
    ];
  }
  if (scenario === "permission") {
    return [explore, {
      agent: "general", description: "Investigate the deployment failure", state: "permission",
      childSessionId: permissionChildSessionId ?? child("permission"),
    }];
  }
  if (scenario === "question") {
    return [explore, { agent: "planner", description: "Plan the data migration", state: "question", childSessionId: child("planner") }];
  }
  return [
    { ...explore, state: "done" },
    { agent: "general", description: "Summarize last week's incidents", state: "done", childSessionId: child("general") },
    { agent: "reviewer", description: "Review the pricing copy", state: "done", childSessionId: child("reviewer") },
  ];
}

function createSubagentTrackerEvalMessages(sessionId: string, scenario: SubagentTrackerEvalScenario, agents: readonly SubagentTrackerEvalAgent[]): UIMessage[] {
  const now = Date.now();
  return [
    {
      id: `${sessionId}:eval-tracker-user`,
      role: "user",
      parts: [{ type: "text", text: "Get the billing release ready." }],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-tracker-assistant`,
      role: "assistant",
      parts: agents.map((entry, index) => {
        const base = {
          type: "dynamic-tool" as const,
          toolName: "task",
          toolCallId: `eval-tracker-${scenario}-${index}`,
          input: { description: entry.description, prompt: entry.description, subagent_type: entry.agent },
          callProviderMetadata: { openwork: { childSessionId: entry.childSessionId } },
        };
        if (entry.state === "done") return { ...base, state: "output-available" as const, output: "Finished." };
        if (entry.state === "error") return { ...base, state: "output-error" as const, errorText: "Task failed: 3 tests did not pass." };
        if (entry.state === "stopped") return { ...base, state: "output-error" as const, errorText: "The operation was aborted." };
        return { ...base, state: "input-available" as const };
      }),
      metadata: { opencode: { created: now + 1 } },
    },
  ];
}

function createChatLoadingEvalMessages(sessionId: string): UIMessage[] {
  return [{
    id: `${sessionId}:eval-chat-loading-user`,
    role: "user",
    parts: [{ type: "text", text: "Confirm the loading treatment." }],
    metadata: { opencode: { created: Date.now() } },
  }];
}

function createImageLightboxEvalImageUrl(width: number, height: number, label: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#dbeafe"/><text x="50%" y="50%" font-family="sans-serif" font-size="${Math.round(Math.min(width, height) / 8)}" text-anchor="middle" dominant-baseline="middle" fill="#1e3a8a">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function createImageLightboxEvalMessages(sessionId: string): UIMessage[] {
  const now = Date.now();
  return [
    {
      id: `${sessionId}:eval-image-lightbox-user`,
      role: "user",
      parts: [
        {
          type: "file",
          mediaType: "image/svg+xml",
          filename: "landscape-screenshot.svg",
          url: createImageLightboxEvalImageUrl(2000, 1112, "landscape 2000x1112"),
        },
        {
          type: "file",
          mediaType: "image/svg+xml",
          filename: "small-icon.svg",
          url: createImageLightboxEvalImageUrl(180, 180, "icon"),
        },
        { type: "text", text: "Inspect these images." },
      ],
      metadata: { opencode: { created: now } },
    },
    {
      id: `${sessionId}:eval-image-lightbox-assistant`,
      role: "assistant",
      parts: [
        {
          type: "file",
          mediaType: "image/svg+xml",
          filename: "portrait-screenshot.svg",
          url: createImageLightboxEvalImageUrl(1112, 2000, "portrait 1112x2000"),
        },
      ],
      metadata: { opencode: { created: now + 1, completed: now + 2_000 } },
    },
  ];
}

type EvalSessionError = Pick<SessionErrorCardError, "message" | "presentation"> & {
  retry?: { kind: "resume"; prompt: string };
};

export function useSessionSurfaceEvals({
  sessionId,
  workspaceId,
  isControlTarget,
  setEvalMarkdownMessages,
  setEvalThreadStatus,
  setError,
}: {
  sessionId: string;
  workspaceId: string;
  isControlTarget: boolean;
  setEvalMarkdownMessages: (messages: UIMessage[]) => void;
  setEvalThreadStatus: (status: ThreadStatus) => void;
  setError: (error: EvalSessionError | null) => void;
}) {
  const seedMarkdownPrimitiveControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.markdown_primitive.seed_chat",
      label: "Seed markdown primitive chat proof",
      description: "Dev-only eval hook that renders deterministic Markdown in the active conversation.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: (args) => {
        const text = args && typeof args === "object" && "text" in args && typeof args.text === "string" ? args.text : undefined;
        const seeded = createMarkdownPrimitiveEvalMessages(sessionId, text);
        setEvalMarkdownMessages(seeded.messages);
        return {
          ok: true,
          assistantMessageId: seeded.assistantMessageId,
          messageCount: seeded.messages.length,
        };
      },
    };
  }, [sessionId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedMarkdownPrimitiveControlAction : null);
  const setMermaidEvalThemeControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.mermaid.set_theme",
      label: "Set the Mermaid eval theme",
      description: "Dev-only eval hook that changes the app theme through the production theme API.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: (args) => {
        const mode = args && typeof args === "object" && "mode" in args ? args.mode : null;
        if (mode !== "light" && mode !== "dark") throw new Error("Mermaid eval theme must be light or dark.");
        setThemeMode(mode);
        return { ok: true, mode };
      },
    };
  }, [sessionId]);
  useControlAction(isControlTarget ? setMermaidEvalThemeControlAction : null);
  const seedMarkdownMathControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.markdown_math.seed_chat",
      label: "Seed markdown math chat proof",
      description: "Dev-only eval hook that renders deterministic LaTeX math in the active conversation.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: (args) => {
        const stage = typeof args === "object" && args !== null && "stage" in args && typeof args.stage === "number"
          ? args.stage
          : MARKDOWN_MATH_EVAL_STAGES.length;
        const seeded = createMarkdownMathEvalMessages(sessionId, stage);
        setEvalMarkdownMessages(seeded.messages);
        return {
          ok: true,
          assistantMessageId: seeded.assistantMessageId,
          messageCount: seeded.messages.length,
        };
      },
    };
  }, [sessionId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedMarkdownMathControlAction : null);
  const seedChatTranscriptControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.chat_transcript.seed",
      label: "Seed chat transcript proof",
      description: "Dev-only eval hook that renders a deterministic transcript with capability calls, aggregated tools, thinking, links, and file chips.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: () => {
        const seeded = createChatTranscriptEvalMessages(sessionId);
        setEvalMarkdownMessages(seeded.messages);
        return { ok: true, messageCount: seeded.messages.length };
      },
    };
  }, [sessionId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedChatTranscriptControlAction : null);
  const seedTextActivityControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.text_activity.seed",
      label: "Seed text-first activity proof",
      description: "Dev-only eval hook that renders one finished turn with commands, file reads and edits, a search, a failure, an OpenWork capability, a timed thought and a GitHub pull request link.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: () => {
        const messages = createTextActivityEvalMessages(sessionId);
        setEvalMarkdownMessages(messages);
        return { ok: true, messageCount: messages.length };
      },
    };
  }, [sessionId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedTextActivityControlAction : null);
  const seedConnectorToolCallControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.connector_tool_call.seed",
      label: "Seed a branded connector tool call",
      description: "Dev-only eval hook that renders a deterministic connector-backed capability call.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: () => {
        setEvalMarkdownMessages(createConnectorToolCallEvalMessages(sessionId));
        return { ok: true, connector: "Google Workspace" };
      },
    };
  }, [sessionId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedConnectorToolCallControlAction : null);
  const seedSessionErrorControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.session_error.seed",
      label: "Seed a provider session error",
      description: "Dev-only eval hook that renders a failed turn with a provider API error (status, code, response body) through the live session-error presentation path.",
      sideEffect: "mutation",
      disabled: !sessionId,
      args: [
        { name: "kind", type: "string", description: "Optional disk-full, database-error, or gateway-usage-limit fixture." },
        { name: "surface", type: "string", description: "Optional banner instead of the transcript." },
      ],
      execute: (args) => {
        const kind = args && typeof args === "object" && "kind" in args ? args.kind : null;
        const error = kind === "disk-full" || kind === "database-error"
          ? { name: "SqlError", data: { message: `effect/sql/SqlError: Failed to execute statement\n    at runLoop (/$bunfs/root/chunk.js:25:2045)${kind === "disk-full" ? "\nCaused by: ENOSPC: no space left on device, write" : ""}` } }
          : kind === "gateway-usage-limit"
            ? { name: "APIError", data: { message: "You have reached your AI Gateway usage limit.", statusCode: 429 } }
            : SESSION_ERROR_EVAL_PAYLOAD;
        if (args && typeof args === "object" && "surface" in args && args.surface === "banner") {
          setEvalMarkdownMessages([]);
          setError(kind === "gateway-usage-limit"
            ? { message: error.data.message, presentation: presentOpencodeSessionError(error), retry: { kind: "resume", prompt: interruptedTaskRecoveryPrompt } }
            : { message: error.data.message });
        } else {
          setError(null);
          setEvalMarkdownMessages(createSessionErrorEvalMessages(sessionId, error));
        }
        return { ok: true };
      },
    };
  }, [sessionId, setError, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedSessionErrorControlAction : null);
  const seedFailureScenarioControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.failure_scenario.seed",
      label: "Seed a failed or recovered turn",
      description: "Dev-only eval hook that renders failed steps and session errors through the live transcript path.",
      sideEffect: "mutation",
      disabled: !sessionId,
      args: [
        { name: "scenario", type: "string", description: FAILURE_SCENARIOS.join(", ") },
        { name: "step", type: "number", description: `For live: 1-${LIVE_FAILURE_STEPS} while running, higher once finished.` },
      ],
      execute: (args) => {
        const scenario = args && typeof args === "object" && "scenario" in args ? args.scenario : null;
        if (!isFailureScenario(scenario)) throw new Error(`Unsupported scenario: ${String(scenario)}`);
        setError(null);
        const step = args && typeof args === "object" && "step" in args && typeof args.step === "number" ? args.step : null;
        const live = scenario === "live" && step !== null ? createLiveFailureEvalMessages(sessionId, step) : null;
        setEvalMarkdownMessages(live?.messages ?? createFailureScenarioEvalMessages(sessionId, scenario));
        useSessionActivityStore.getState().setRunStatus(workspaceId, sessionId, live?.running ? { type: "busy" } : { type: "idle" });
        return { ok: true, scenario };
      },
    };
  }, [sessionId, workspaceId, setError, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedFailureScenarioControlAction : null);
  const seedSessionLifecycleControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.session_lifecycle.seed_unfinished_tools",
      label: "Seed unfinished tool lifecycle proof",
      description: "Dev-only eval hook that reconciles unfinished current-turn tools with the active task lifecycle.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: (args) => {
        const lifecycle = typeof args === "object" && args !== null && "lifecycle" in args
          ? args.lifecycle
          : "idle";
        if (lifecycle !== "active" && lifecycle !== "waiting" && lifecycle !== "idle") {
          throw new Error(`Unsupported lifecycle: ${String(lifecycle)}`);
        }

        setEvalMarkdownMessages(createSessionLifecycleEvalMessages(sessionId));
        const activity = useSessionActivityStore.getState();
        activity.replaceWaitingRequests(workspaceId, sessionId, "permission", []);
        activity.replaceWaitingRequests(workspaceId, sessionId, "question", []);
        activity.clearError(workspaceId, sessionId);
        activity.setCompacting(workspaceId, sessionId, false);
        activity.setRunStatus(
          workspaceId,
          sessionId,
          lifecycle === "active" ? { type: "busy" } : { type: "idle" },
        );
        if (lifecycle === "waiting") {
          activity.setWaitingRequest(
            workspaceId,
            sessionId,
            "question",
            "eval-session-lifecycle-question",
            true,
          );
        }
        return { ok: true, lifecycle };
      },
    };
  }, [sessionId, workspaceId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedSessionLifecycleControlAction : null);
  const seedSubagentActivityControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.task_activity.seed",
      label: "Seed running delegated-task activity proof",
      description: "Dev-only eval hook that renders a deterministic running delegated-task row.",
      sideEffect: "mutation",
      disabled: !sessionId,
      args: [
        { name: "childSessionId", type: "string", description: "Optional child session represented by the task row." },
        { name: "withFollowup", type: "boolean", description: "Include a user follow-up after the delegated task." },
      ],
      execute: (args) => {
        const rawChildSessionId = args && typeof args === "object" ? Reflect.get(args, "childSessionId") : undefined;
        const childSessionId = typeof rawChildSessionId === "string" && rawChildSessionId.trim()
          ? rawChildSessionId.trim()
          : undefined;
        const withFollowup = Boolean(args && typeof args === "object" && Reflect.get(args, "withFollowup") === true);
        setEvalMarkdownMessages(createSubagentActivityEvalMessages(sessionId, childSessionId, withFollowup));
        setEvalThreadStatus("streaming");
        useSessionActivityStore.getState().setRunStatus(
          workspaceId,
          sessionId,
          { type: "busy" },
        );
        return { ok: true, childSessionId: childSessionId ?? null };
      },
    };
  }, [sessionId, workspaceId, setEvalMarkdownMessages, setEvalThreadStatus]);
  useControlAction(isControlTarget ? seedSubagentActivityControlAction : null);
  const seedSubagentTrackerControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.subagent_tracker.seed",
      label: "Seed the composer's sub-agent list",
      description: "Dev-only eval hook that renders one turn's sub-agents in a named state mix.",
      sideEffect: "mutation",
      disabled: !sessionId,
      args: [
        { name: "scenario", type: "string", description: "one, mixed, permission, question or done." },
        { name: "permissionChildSessionId", type: "string", description: "Child session that already asks for approval (from eval.child_permission.seed)." },
        { name: "parentIdle", type: "boolean", description: "Leave the parent turn finished instead of running." },
      ],
      execute: (args) => {
        const scenario = args && typeof args === "object" ? Reflect.get(args, "scenario") : undefined;
        if (!isSubagentTrackerEvalScenario(scenario)) return { ok: false, error: `Unknown scenario ${String(scenario)}` };
        const rawPermissionChild = args && typeof args === "object" ? Reflect.get(args, "permissionChildSessionId") : undefined;
        const permissionChild = typeof rawPermissionChild === "string" && rawPermissionChild.trim() ? rawPermissionChild.trim() : undefined;
        const parentIdle = Boolean(args && typeof args === "object" && Reflect.get(args, "parentIdle") === true);
        const agents = subagentTrackerEvalAgents(sessionId, scenario, permissionChild);
        const store = useSessionActivityStore.getState();
        for (const entry of agents) {
          if (entry.state === "working" || entry.state === "permission" || entry.state === "question") {
            store.setRunStatus(workspaceId, entry.childSessionId, { type: "busy" });
          } else {
            store.setRunStatus(workspaceId, entry.childSessionId, { type: "idle" });
          }
          if (entry.state === "permission" && !permissionChild) {
            store.setWaitingRequest(workspaceId, entry.childSessionId, "permission", `${entry.childSessionId}:permission`, true);
          }
          if (entry.state === "question") {
            store.setWaitingRequest(workspaceId, entry.childSessionId, "question", `${entry.childSessionId}:question`, true);
          }
        }
        setEvalMarkdownMessages(createSubagentTrackerEvalMessages(sessionId, scenario, agents));
        setEvalThreadStatus(parentIdle ? "ready" : "streaming");
        store.setRunStatus(workspaceId, sessionId, parentIdle ? { type: "idle" } : { type: "busy" });
        return { ok: true, scenario, childSessionIds: agents.map((entry) => entry.childSessionId) };
      },
    };
  }, [sessionId, workspaceId, setEvalMarkdownMessages, setEvalThreadStatus]);
  useControlAction(isControlTarget ? seedSubagentTrackerControlAction : null);
  const seedChatLoadingControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.chat_loading.seed",
      label: "Seed chat loading shimmer proof",
      description: "Dev-only eval hook that renders the main chat loading treatment.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: () => {
        setEvalMarkdownMessages(createChatLoadingEvalMessages(sessionId));
        setEvalThreadStatus("streaming");
        useSessionActivityStore.getState().setRunStatus(
          workspaceId,
          sessionId,
          { type: "busy" },
        );
        return { ok: true };
      },
    };
  }, [sessionId, workspaceId, setEvalMarkdownMessages, setEvalThreadStatus]);
  useControlAction(isControlTarget ? seedChatLoadingControlAction : null);
  const seedImageLightboxControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.image_lightbox.seed",
      label: "Seed image lightbox proof",
      description: "Dev-only eval hook that renders user and assistant image parts with known pixel sizes.",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: () => {
        const seeded = createImageLightboxEvalMessages(sessionId);
        setEvalMarkdownMessages(seeded);
        return { ok: true, messageCount: seeded.length };
      },
    };
  }, [sessionId, setEvalMarkdownMessages]);
  useControlAction(isControlTarget ? seedImageLightboxControlAction : null);
}

export function useSessionSnapshotFailureEval(
  sessionId: string,
  isControlTarget: boolean,
  evalSnapshotFailureRef: RefObject<boolean>,
  refetch: () => Promise<{ isError: boolean }>,
) {
  const failSessionSnapshotControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;

    return {
      id: "eval.session_snapshot.fail",
      label: "Force the session snapshot query to fail",
      sideEffect: "mutation",
      disabled: !sessionId,
      execute: async () => {
        evalSnapshotFailureRef.current = true;
        const result = await refetch();
        return { ok: true, isError: result.isError };
      },
    };
  }, [sessionId, evalSnapshotFailureRef, refetch]);
  useControlAction(isControlTarget ? failSessionSnapshotControlAction : null);
}
