import type { UIMessage } from "ai";

import { remoteTranscriptToUIMessages } from "@/lib/remote-transcript-messages";
import type { RemoteTranscriptMessage, RemoteTranscriptPart } from "@/lib/remote-session-thread";
import { presentOpencodeSessionError } from "../sync/session-error";
import { createSessionErrorUIMessage } from "../sync/usechat-adapter";

export const FAILURE_SCENARIOS = ["recovered", "live", "failed-turn", "stream-stall", "raw-error", "model-busy"] as const;
export type FailureScenario = (typeof FAILURE_SCENARIOS)[number];

export function isFailureScenario(value: unknown): value is FailureScenario {
  return FAILURE_SCENARIOS.some((scenario) => scenario === value);
}

function call(id: string, name: string, capability: string | null, status: "completed" | "error", at: number, error: string | null = null): RemoteTranscriptPart {
  return {
    type: "tool", id, name, status, title: null, input: capability ? JSON.stringify({ name: capability }) : null,
    output: status === "completed" ? "{}" : null, error, truncated: false, startedAt: at, endedAt: at + 2_000,
  };
}

function remoteTurn(sessionId: string, now: number, question: string, parts: RemoteTranscriptPart[], error: string | null = null, running = false): UIMessage[] {
  const user: RemoteTranscriptMessage = { id: `${sessionId}:failure-user`, role: "user", text: question, steps: 0, error: null, createdAt: now, completedAt: now, parts: [] };
  const reply: RemoteTranscriptMessage = {
    id: `${sessionId}:failure-reply`, role: "assistant", text: "", steps: parts.length, error,
    createdAt: now + 1_000, completedAt: running ? null : now + 73_000, parts,
  };
  return remoteTranscriptToUIMessages([user, reply], { running });
}

const ADS_QUESTION = "How did the Reddit and LinkedIn ads do this week?";
const ADS_ANSWER = "PostHog shows Reddit's first downloader, but desktop clicks stayed flat despite 18% more visitors. I couldn't reach the LinkedIn or Reddit ad accounts, so their numbers aren't checked yet.";

function adsSteps(now: number): RemoteTranscriptPart[] {
  return [
    call("c1", "search_capabilities", null, "error", now + 2_000),
    call("c2", "execute_capability", "posthog:query", "completed", now + 6_000),
    call("c3", "execute_capability", "linkedin:ad-accounts", "error", now + 10_000),
    call("c4", "execute_capability", "linkedin:ad-accounts", "error", now + 14_000),
    call("c5", "execute_capability", "reddit:ad-accounts", "error", now + 18_000),
    call("c6", "execute_capability", "posthog:query", "completed", now + 22_000),
  ];
}

export const LIVE_FAILURE_STEPS = 6;

export function createLiveFailureEvalMessages(sessionId: string, step: number): { messages: UIMessage[]; running: boolean } {
  const now = Date.now() - 30_000;
  const steps = adsSteps(now);
  if (step > LIVE_FAILURE_STEPS) return { messages: remoteTurn(sessionId, now, ADS_QUESTION, [...steps, { type: "text", text: ADS_ANSWER }]), running: false };
  const shown = steps.slice(0, Math.max(1, step)).map((part, index, list) => index === list.length - 1 && part.type === "tool"
    ? { ...part, status: "running", output: null, error: null, endedAt: null }
    : part);
  return { messages: remoteTurn(sessionId, now, ADS_QUESTION, shown, null, true), running: true };
}

function failedEngineTurn(sessionId: string, now: number, question: string, error: unknown): UIMessage[] {
  return [
    { id: `${sessionId}:failure-user`, role: "user", parts: [{ type: "text", text: question }], metadata: { opencode: { created: now } } },
    {
      id: `${sessionId}:failure-steps`, role: "assistant",
      parts: [
        { type: "dynamic-tool", toolName: "read", toolCallId: `${sessionId}:failure-read`, state: "output-available", input: { filePath: "/Users/me/notes/launch-plan.md" }, output: "" },
        { type: "dynamic-tool", toolName: "grep", toolCallId: `${sessionId}:failure-grep`, state: "output-available", input: { pattern: "pricing", path: "notes" }, output: "" },
      ],
      metadata: { opencode: { created: now + 1_000, completed: now + 9_000 } },
    },
    createSessionErrorUIMessage(`${sessionId}:failure`, presentOpencodeSessionError(error), { created: now + 40_000 }),
  ];
}

export function createFailureScenarioEvalMessages(sessionId: string, scenario: FailureScenario): UIMessage[] {
  const now = Date.now() - 120_000;
  switch (scenario) {
    case "recovered":
      return remoteTurn(sessionId, now, ADS_QUESTION, [...adsSteps(now), { type: "text", text: ADS_ANSWER }]);
    case "live":
      return createLiveFailureEvalMessages(sessionId, LIVE_FAILURE_STEPS + 1).messages;
    case "failed-turn":
      return remoteTurn(sessionId, now, "Sign in to LinkedIn and pause the old ad set.", [
        call("d1", "desktop", null, "error", now + 2_000),
        call("d2", "desktop", null, "error", now + 8_000),
        call("d3", "desktop", null, "error", now + 14_000),
        call("d4", "desktop", null, "error", now + 20_000),
      ], "The browser isn't responding. No login was submitted and no ads were changed.");
    case "stream-stall":
      return failedEngineTurn(sessionId, now, "Keep everything in Den for now and drop the Linear sync.",
        { name: "APIError", data: { message: "API Error: Stream idle timeout - no chunks received" } });
    case "raw-error":
      return failedEngineTurn(sessionId, now, "Summarise the launch plan.",
        { name: "UnknownError", data: { message: "TypeError: Cannot read properties of undefined (reading 'content')" } });
    case "model-busy":
      return failedEngineTurn(sessionId, now, "Summarise the launch plan.",
        { name: "APIError", data: { message: "Service Unavailable", statusCode: 503 } });
  }
}
